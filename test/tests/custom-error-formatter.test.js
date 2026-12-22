describe('graphql - custom error formatter function', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const { gql } = require('../util')

  // Custom contexts replace the adapter's context value, which carries the configured error formatter
  const contexts = {
    '/graphql-custom-context': () => ({ custom: true }),
    '/graphql-static-context': { custom: true }
  }
  cds.on('served', () => {
    const GraphQLAdapter = require('../../lib/GraphQLAdapter')
    for (const [endpoint, context] of Object.entries(contexts)) {
      const adapter = new GraphQLAdapter({
        services: { CustomErrorFormatterService: cds.services.CustomErrorFormatterService },
        errorFormatter: cds.env.protocols.graphql.errorFormatter,
        context
      })
      cds.app.use(
        endpoint,
        cds.middlewares.before,
        adapter.router,
        cds.middlewares.after.map(h => h.bind(adapter))
      )
    }
  })

  const { axios, POST } = cds.test(path.join(__dirname, '../resources/custom-error-formatter'))
  // Prevent axios from throwing errors for non 2xx status codes
  axios.defaults.validateStatus = false

  test.each(['/graphql', ...Object.keys(contexts)])(
    '%s: response contains error formatted by a custom error formatter function',
    async endpoint => {
      const query = gql`
        {
          CustomErrorFormatterService {
            A {
              nodes {
                ID
              }
            }
          }
        }
      `
      const errors = [
        {
          message: expect.stringMatching(/oops! multiple/i),
          extensions: {
            custom: 'This property is added by the custom error formatter',
            count: expect.any(Number),
            details: [
              {
                message: 'Oops! Some Custom Error Message 1',
                custom: 'This property is added by the custom error formatter',
                count: expect.any(Number)
              },
              {
                message: 'Oops! Some Custom Error Message 2',
                custom: 'This property is added by the custom error formatter',
                count: expect.any(Number)
              }
            ]
          }
        }
      ]
      const response = await POST(endpoint, { query })
      expect(response.data).toMatchObject({ errors })
      // The formatter counts its calls: details are formatted before the outer error
      const [{ extensions }] = response.data.errors
      expect(extensions.details[0].count).toBeLessThan(extensions.details[1].count)
      expect(extensions.details[1].count).toBeLessThan(extensions.count)
    }
  )

  test.each(['/graphql', ...Object.keys(contexts)])(
    '%s: errors raised before execution are formatted by the custom error formatter function',
    async endpoint => {
      const response = await POST(endpoint, '{ "query": ', { headers: { 'content-type': 'application/json' } })
      expect(response.status).toBe(400)
      expect(response.data).toEqual({
        errors: [
          {
            message: expect.stringMatching(/^Oops! /),
            extensions: { custom: 'This property is added by the custom error formatter', count: expect.any(Number) }
          }
        ]
      })
    }
  )
})
