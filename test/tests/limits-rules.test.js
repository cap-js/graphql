describe('graphql - query limits rules', () => {
  const cds = require('@sap/cds')
  // Load @cap-js/graphql plugin to ensure .to.gql and .to.graphql compile targets are registered
  require('../../cds-plugin')
  const { parse, validate, GraphQLError } = require('graphql')
  const {
    DEFAULT_LIMITS,
    resolveLimits,
    getValidationRules,
    MaxFieldsRule,
    createSelectionSetAnalyzer
  } = require('../../lib/limits')
  const enrich = require('../../lib/resolvers/parse/ast/enrich')
  const { models } = require('../resources')
  const { fakeInfoObject, gql, limitsQueries } = require('../util')

  let bookshopSchema

  beforeAll(async () => {
    const bookshopModel = models.find(m => m.name === 'bookshop-graphql')
    const csn = await cds.load(bookshopModel.files)
    bookshopSchema = cds.compile(csn).to.gql({ as: 'object' })
  })

  const _analyze = query => {
    const document = parse(query)
    const fragments = Object.fromEntries(
      document.definitions.filter(d => d.kind === 'FragmentDefinition').map(f => [f.name.value, f])
    )
    return createSelectionSetAnalyzer(name => fragments[name])(document.definitions[0].selectionSet)
  }

  describe('configuration', () => {
    test('defaults apply if nothing is configured', () => {
      expect(resolveLimits()).toEqual(DEFAULT_LIMITS)
      expect(DEFAULT_LIMITS).toEqual({ depth: 20, aliases: 100, fields: 1000 })
    })

    test('configured limits override defaults individually', () => {
      expect(resolveLimits({ depth: 5 })).toEqual({ ...DEFAULT_LIMITS, depth: 5 })
    })

    test('each limit can be disabled individually', () => {
      expect(resolveLimits({ depth: false })).toEqual({ aliases: 100, fields: 1000 })
      expect(resolveLimits({ aliases: false })).toEqual({ depth: 20, fields: 1000 })
      expect(resolveLimits({ fields: false })).toEqual({ depth: 20, aliases: 100 })
    })

    test('all limits can be disabled at once', () => {
      expect(resolveLimits(false)).toEqual({})
      expect(getValidationRules(resolveLimits(false))).toEqual([])
    })

    test('invalid limits are rejected instead of silently disabling the limit', () => {
      expect(() => resolveLimits({ depth: 'deep' })).toThrow(/cds\.protocols\.graphql\.limits\.depth/)
      expect(() => resolveLimits({ fields: -1 })).toThrow(/positive integer or false/)
      expect(() => resolveLimits({ aliases: true })).toThrow(/positive integer or false/)
    })
  })

  describe('analysis of documents', () => {
    test('depth, fields and aliases are counted through fragment spreads and inline fragments', () => {
      const result = _analyze(gql`
        {
          AdminService {
            ...ServiceFields
          }
        }

        fragment ServiceFields on AdminService {
          Books {
            nodes {
              ... on AdminService_Books {
                bookTitle: title
                ...BookFields
              }
            }
          }
        }

        fragment BookFields on AdminService_Books {
          author {
            authorName: name
          }
        }
      `)
      // AdminService > Books > nodes > author > authorName
      expect(result).toEqual({ depth: 5, fields: 6, aliases: 2 })
    })

    test('fragment cycles do not prevent termination', () => {
      const result = _analyze(gql`
        {
          ...A
        }

        fragment A on Query {
          a {
            ...B
          }
        }

        fragment B on Query {
          b {
            ...A
          }
          ...Unknown
        }
      `)
      expect(result).toEqual({ depth: 2, fields: 2, aliases: 0 })
    })

    test('long fragment chains do not exceed the call stack', () => {
      let query = '{ ...F0 }'
      for (let i = 0; i < 5000; i++) query += ` fragment F${i} on Q { a { ...F${i + 1} } }`
      query += ' fragment F5000 on Q { b }'
      expect(_analyze(query)).toEqual({ depth: 5001, fields: 5001, aliases: 0 })
    })

    test('exponential fragment expansion is computed in linear time', () => {
      const start = performance.now()
      const result = _analyze(limitsQueries.fragmentBomb(50))
      expect(performance.now() - start).toBeLessThan(100)
      expect(result.fields).toBeGreaterThan(2 ** 50)
    })
  })

  describe('validation rules', () => {
    test('field limit alone rejects a fragment bomb', () => {
      const document = parse(limitsQueries.fragmentBomb(30))
      const start = performance.now()
      const errors = validate(bookshopSchema, document, [MaxFieldsRule(1000)])
      expect(performance.now() - start).toBeLessThan(500)
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toMatch(/maximum of 1000 fields after fragment expansion/)
    })

    test('each operation of a document is validated separately', () => {
      const document = parse(`
        query Shallow { AdminService { Genres { nodes { ID } } } }
        query Deep ${limitsQueries.nested(6)}
      `)
      const errors = validate(bookshopSchema, document, getValidationRules({ depth: 5 }))
      expect(errors).toHaveLength(1)
      expect(errors[0].message).toMatch(/maximum depth of 5 \(found 6\)/)
      expect(errors[0].locations).toEqual([{ line: 3, column: 9 }])
    })
  })

  describe('adapter guard for documents that bypassed validation', () => {
    test('fragment expansion beyond the limits throws before the document is expanded', () => {
      const info = fakeInfoObject(parse(limitsQueries.fragmentBomb(30)), bookshopSchema, 'Query')
      const start = performance.now()
      expect(() => enrich(info)).toThrow(GraphQLError)
      expect(() => enrich(info, { aliases: 100 })).toThrow(/maximum of 100 aliases/)
      expect(() => enrich(info, { fields: 1000 })).toThrow(/maximum of 1000 fields after fragment expansion/)
      expect(() => enrich(info, { depth: 20 })).toThrow(/maximum depth of 20 \(found 34\)/)
      expect(performance.now() - start).toBeLessThan(500)
    })

    test('documents within the limits are expanded', () => {
      const info = fakeInfoObject(parse(limitsQueries.fragmentBomb(2)), bookshopSchema, 'Query')
      expect(() => enrich(info)).not.toThrow()
    })
  })
})
