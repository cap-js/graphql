const cds = require('@sap/cds')

// CDS_ENV may be a profile list (e.g. prod,hybrid), and cds does not alias the short profile 'prod' to cds.env.production
const IS_PRODUCTION =
  !!cds.env.production || cds.env.profiles.some(profile => profile === 'production' || profile === 'prod')

// Like the CAP index page, GraphiQL is a development tool that is off in production unless explicitly enabled.
// IS_PRODUCTION also covers the 'prod' profile, which cds.env.production does not.
const isGraphiQLEnabled = options => options?.graphiql ?? !IS_PRODUCTION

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
