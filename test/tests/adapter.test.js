describe('graphql - adapter', () => {
  const cds = require('@sap/cds')
  const path = require('path')
  const GraphQLAdapter = require('../../lib/GraphQLAdapter')

  cds.test(path.join(__dirname, '../resources/bookshop-graphql'))

  const options = () => ({ services: { AdminService: cds.services.AdminService }, graphiql: false })

  test('can be called without new, returning its router like the earlier factory function', () => {
    const router = GraphQLAdapter(options())
    expect(router).toEqual(expect.any(Function))
    expect(router.stack).toEqual(expect.any(Array))
    expect(new GraphQLAdapter(options())).toBeInstanceOf(GraphQLAdapter)
  })

  // graphql-http accepts a function returning the schema per request
  test('accepts a schema function', () => {
    const { generateSchema4 } = require('../../lib/schema')
    const schema = generateSchema4(options().services)
    expect(() => new GraphQLAdapter({ ...options(), schema: () => schema })).not.toThrow()
  })

  test('localizes errors in a given locale, else the one of the request', () => {
    const adapter = new GraphQLAdapter(options())
    const { messages } = cds.i18n
    expect(messages.at('ASSERT_MANDATORY', 'de')).not.toBe(messages.at('ASSERT_MANDATORY', 'en'))
    const error = () => Object.assign(new Error('ASSERT_MANDATORY'), { status: 400 })
    // As serialized for responses, since @sap/cds 9 localizes the messages in toJSON
    const message = err => (err.toJSON ? err.toJSON() : err).message
    cds.context = { locale: 'en' }
    try {
      expect(message(adapter.localized(error(), 'de'))).toBe(messages.at('ASSERT_MANDATORY', 'de'))
      expect(message(adapter.localized(error()))).toBe(messages.at('ASSERT_MANDATORY', 'en'))
    } finally {
      cds.context = undefined
    }
  })

  describe('error middleware', () => {
    const passedOn = err => {
      let result
      new GraphQLAdapter(options()).error(err, {}, {}, e => (result = e))
      return result
    }

    test('passes 401 on unchanged, so the final error handler can request a login', () => {
      expect(passedOn(401)).toBe(401)
    })

    // The final error handler of @sap/cds 10 reads the status from an error object and would respond with 500
    test('turns status codes into error objects', () => {
      expect(passedOn(403)).toEqual({ status: 403, code: '403', message: 'Forbidden' })
    })
  })

  describe('response4', () => {
    test('returns errors in the GraphQL response format', () => {
      const body = new GraphQLAdapter(options()).response4({ error: Object.assign(new Error('Boom'), { status: 400 }) })
      expect(body).toEqual({
        errors: [expect.objectContaining({ message: 'Boom', extensions: expect.objectContaining({ code: '400' }) })]
      })
    })

    // Custom middlewares may call next() with plain objects, which have no stack trace to format
    test('handles plain error objects without a stack', () => {
      const response4 = new GraphQLAdapter(options()).response4({
        error: { status: 403, code: '403', message: 'Forbidden' }
      })
      // As sent to the client
      const body = JSON.parse(JSON.stringify(response4))
      expect(body.errors[0]).toMatchObject({ message: 'Forbidden', extensions: { code: '403' } })
      expect(body.errors[0].extensions).not.toHaveProperty('stacktrace')
    })
  })
})
