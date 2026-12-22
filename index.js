const cds = require('@sap/cds')
const DEBUG = cds.debug('adapters')
const GraphQLAdapter = require('./lib/GraphQLAdapter')
const { addLinkToIndexHtml } = require('./lib/utils')

let services
const collectServicesAndMountAdapter = (srv, options) => {
  if (!services) {
    services = {}

    cds.on('serving', service => {
      // Add link to GraphiQL in service index HTML
      addLinkToIndexHtml(service, options)
    })

    cds.on('served', () => {
      const adapter = new GraphQLAdapter({ ...options, services })
      // Bound like cds.service.protocols.serve() does, so the final error handler uses this adapter's logger and response4
      cds.app.use (options.path, cds.middlewares.before, adapter.router, cds.middlewares.after.map(h => h.bind(adapter)))
      DEBUG?.('app.use(', options.path, ', ... )')
    })
  }
  services[srv.name] = srv
  // All services are served on a single endpoint, rather than on a path per service
  for (const endpoint of srv.endpoints ?? []) if (endpoint.kind === 'graphql') endpoint.path = options.path
}

module.exports = collectServicesAndMountAdapter
