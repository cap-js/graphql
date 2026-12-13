const cds = require('@sap/cds')

const IS_PRODUCTION = process.env.NODE_ENV === 'production' || process.env.CDS_ENV === 'prod'

// Like the CAP index page, GraphiQL is a development tool that is off in production unless explicitly enabled.
// Also honors IS_PRODUCTION, which additionally treats CDS_ENV=prod as production.
const isGraphiQLEnabled = options => options.graphiql ?? !(cds.env.production || IS_PRODUCTION)

const gqlName = cdsName => cdsName.replace(/\./g, '_')

function addLinkToIndexHtml(service, options) {
  if (!isGraphiQLEnabled(options)) return

  const gqlProvider = (entity, endpoint) => {
    if (entity) return
    if (endpoint?.kind !== 'graphql') return
    return { href: options.path, name: 'GraphiQL', title: 'Show in GraphiQL' }
  }

  if (!service.$linkProviders) service.$linkProviders = []
  service.$linkProviders.push(gqlProvider)
}

module.exports = { IS_PRODUCTION, gqlName, isGraphiQLEnabled, addLinkToIndexHtml }
