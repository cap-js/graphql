const path = require('path')
const express = require('express')
const router = express.Router()
const fs = require('node:fs')
const crypto = require('node:crypto')

const html = fs.readFileSync(path.join(__dirname, 'graphiql.html'), 'utf8')

const contentSecurityPolicy = nonce =>
  [
    "default-src 'none'",
    // Only elements carrying the per-response nonce load, so no CDN host needs to be allowlisted
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    // GraphiQL's CSS embeds its fonts and icons as data URIs
    'font-src data:',
    'img-src data:',
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ')

router.get('/', (req, res, next) => {
  // Forward GET requests with query URL parameter to GraphQL server
  if (req.query.query) return next()
  const nonce = crypto.randomBytes(16).toString('base64')
  res.set({
    // The body embeds a per-response nonce, so a shared cache must never serve it to another client
    'Cache-Control': 'no-store',
    'Content-Security-Policy': contentSecurityPolicy(nonce),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  })
  return res.type('html').send(html.replaceAll('{{nonce}}', nonce))
})

module.exports = router
