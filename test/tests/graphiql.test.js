describe('graphql - GraphiQL', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const { gql } = require('../util')

  const { axios, GET, POST } = cds.test(path.join(__dirname, '../resources/bookshop-graphql'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false
  axios.defaults.headers.Authorization = 'Basic YWxpY2U6'

  test('GET request to endpoint should serve HTML containing GraphiQL', async () => {
    const response = await GET('/graphql')
    expect(response.headers['content-type']).toMatch(/text\/html/)
    expect(response.data).toMatch(/<html>[\s\S]*graphiql[\s\S]*<\/html>/)
  })

  describe('security headers', () => {
    const nonceOf = csp => csp.match(/'nonce-([^']+)'/)[1]

    test('GraphiQL HTML response carries a restrictive Content-Security-Policy', async () => {
      const response = await GET('/graphql')
      const csp = response.headers['content-security-policy']
      const nonce = nonceOf(csp)
      expect(csp).toBe(
        [
          "default-src 'none'",
          `script-src 'nonce-${nonce}'`,
          `style-src 'nonce-${nonce}'`,
          'font-src data:',
          'img-src data:',
          "connect-src 'self'",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'"
        ].join('; ')
      )
      expect(csp).not.toMatch(/unsafe-/)
    })

    test('GraphiQL HTML response carries anti-framing and hardening headers', async () => {
      const response = await GET('/graphql')
      expect(response.headers['x-frame-options']).toBe('DENY')
      expect(response.headers['x-content-type-options']).toBe('nosniff')
      expect(response.headers['referrer-policy']).toBe('no-referrer')
      expect(response.headers['cache-control']).toBe('no-store')
    })

    test('every script and style element is bound to a fresh nonce per response', async () => {
      const first = await GET('/graphql')
      const second = await GET('/graphql')
      const nonce = nonceOf(first.headers['content-security-policy'])
      expect(nonce).not.toBe(nonceOf(second.headers['content-security-policy']))
      expect(first.data).not.toMatch(/\{\{nonce\}\}/)
      // The CSP allowlists no host, so every <script>, <style> and stylesheet <link> must carry the nonce
      const tags = first.data.match(/<(script|style|link)\b[^>]*>/g)
      expect(tags.length).toBe(8)
      for (const tag of tags) expect(tag).toContain(`nonce="${nonce}"`)
    })

    test('GraphQL API responses do not carry the GraphiQL headers', async () => {
      const responses = [
        await GET('/graphql?query={AdminService{Books{nodes{title}}}}'),
        await POST('/graphql', { query: '{AdminService{Books{nodes{title}}}}' })
      ]
      for (const response of responses) {
        expect(response.headers['content-type']).toMatch(/application\/(graphql-response\+)?json/)
        expect(response.headers['content-security-policy']).toBeUndefined()
        expect(response.headers['x-frame-options']).toBeUndefined()
      }
    })
  })

  describe('external assets in GraphiQL HTML', () => {
    const fs = require('fs')
    const html = fs.readFileSync(path.join(__dirname, '../../app/graphiql.html'), 'utf8')
    const externalTags = html.match(/<(script|link)\b[^>]*>/g).filter(tag => /\s(src|href)=/.test(tag))
    const urlOf = tag => tag.match(/\s(?:src|href)="([^"]+)"/)[1]

    test('all scripts and stylesheets are loaded from unpkg', () => {
      expect(externalTags.length).toBe(6)
      for (const tag of externalTags) expect(urlOf(tag)).toMatch(/^https:\/\/unpkg\.com\//)
    })

    test('every asset URL pins an exact package version', () => {
      for (const tag of externalTags) {
        // Exact versions only, so that the served bytes cannot change and the integrity hash keeps matching
        expect(urlOf(tag)).toMatch(/^https:\/\/unpkg\.com\/(@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+\/[^@?#]+\.(js|css)$/)
      }
    })

    test('every asset carries a subresource integrity hash and CORS mode', () => {
      for (const tag of externalTags) {
        expect(tag).toMatch(/\sintegrity="sha(384|512)-[A-Za-z0-9+/]+={0,2}"/)
        expect(tag).toMatch(/\scrossorigin="anonymous"/)
      }
    })

    test('every asset carries the nonce placeholder, as the CSP allows nothing else', () => {
      for (const tag of externalTags) expect(tag).toMatch(/\snonce="\{\{nonce\}\}"/)
    })
  })

  test('query via GET request with URL parameter', async () => {
    const query = gql`
      {
        AdminService {
          Books {
            nodes {
              title
            }
          }
        }
      }
    `
    const data = {
      AdminService: {
        Books: {
          nodes: [
            { title: 'Wuthering Heights' },
            { title: 'Jane Eyre' },
            { title: 'The Raven' },
            { title: 'Eleonora' },
            { title: 'Catweazle' }
          ]
        }
      }
    }
    const response = await GET('/graphql?query=' + query)
    expect(response.data).toEqual({ data })
  })

  describe('GraphiQL link provider in service index', () => {
    let capturedService

    // Capture the service during the serving event
    cds.once('serving', service => {
      capturedService = service
    })

    // Helper function to find the GraphQL link provider
    const getGraphQLLinkProvider = () => {
      if (!capturedService?.$linkProviders) return undefined
      return capturedService.$linkProviders.find(provider => {
        const result = provider(null, { kind: 'graphql' })
        return result && result.name === 'GraphiQL'
      })
    }

    test('link provider should be registered on service', () => {
      expect(capturedService).toBeDefined()
      expect(capturedService.$linkProviders).toBeDefined()
      expect(Array.isArray(capturedService.$linkProviders)).toBe(true)

      const graphqlLinkProvider = getGraphQLLinkProvider()
      expect(graphqlLinkProvider).toBeDefined()
      expect(typeof graphqlLinkProvider).toBe('function')
    })

    test('link provider returns nothing when entity is provided', () => {
      const graphqlLinkProvider = getGraphQLLinkProvider()
      const result = graphqlLinkProvider({ name: 'SomeEntity' }, { kind: 'graphql' })
      expect(result).toBeUndefined()
    })

    test('link provider returns nothing when endpoint kind is not graphql', () => {
      const graphqlLinkProvider = getGraphQLLinkProvider()

      // Test various non-GraphQL endpoint kinds
      const testCases = [
        { kind: 'odata' },
        { kind: 'rest' },
        { kind: 'fiori' },
        { kind: null },
        { kind: undefined },
        {},
        null,
        undefined
      ]

      testCases.forEach(endpoint => {
        const result = graphqlLinkProvider(null, endpoint)
        expect(result).toBeUndefined()
      })
    })

    test('link provider returns correct link object for GraphQL endpoint', () => {
      const graphqlLinkProvider = getGraphQLLinkProvider()
      const result = graphqlLinkProvider(null, { kind: 'graphql' })

      expect(result).toBeDefined()
      expect(result).toEqual({
        href: '/graphql',
        name: 'GraphiQL',
        title: 'Show in GraphiQL'
      })
    })

    test('GraphiQL enablement does not throw without options', () => {
      const { isGraphiQLEnabled } = require('../../lib/utils')
      expect(isGraphiQLEnabled(undefined)).toBe(true)
    })

    test('link provider is not registered when GraphiQL is disabled', () => {
      const { addLinkToIndexHtml } = require('../../lib/utils')
      const service = {}
      addLinkToIndexHtml(service, { path: '/graphql', graphiql: false })
      expect(service.$linkProviders).toBeUndefined()
    })

    test('GraphiQL link appears in service index HTML', async () => {
      const response = await GET('/')

      // Verify the response is HTML
      expect(response.headers['content-type']).toMatch(/text\/html/)

      // Check that the response contains the GraphiQL link
      expect(response.data).toMatch(/GraphiQL/)
      expect(response.data).toMatch(/href="\/graphql"/)
    })
  })
})
