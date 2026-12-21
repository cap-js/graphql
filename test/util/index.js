const path = require('path')
const { Kind, versionInfo } = require('graphql')

const SCHEMAS_DIR = path.join(__dirname, '../schemas')

/**
 * Create a fake/mock object that matches the structure of the info object that is passed to resolver functions by the graphql.js library.
 *
 * @param {Object} document - The parsed GraphQL query as returned by the graphql.js parse function.
 * @param {Object} [schema] - The GraphQL schema definition for the schema that the query adheres to.
 * @param {Object} [parentTypeName] - The name of the root type of the current query. Will most likely be 'Query' for queries and 'Mutation' for mutations.
 * @param {Object} [variables] - An object containing key/value pairs representing query variables and their values.
 * @returns {Object} Fake/mocked object that matches info object passed to resolvers.
 */
const fakeInfoObject = (document, schema, parentTypeName, variables) => {
  const operationDefinition = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)
  const fragments = Object.fromEntries(
    document.definitions.filter(d => d.kind === Kind.FRAGMENT_DEFINITION).map(f => [f.name.value, f])
  )
  return {
    fieldNodes: operationDefinition.selectionSet.selections,
    operation: operationDefinition,
    schema,
    parentType: schema.getType(parentTypeName),
    // graphql@17 nests coerced runtime variable values under `.coerced`; graphql@16 exposes them directly
    variableValues: versionInfo.major >= 17 ? { coerced: { ...variables } } : { ...variables },
    fragments
  }
}

/**
 * Dummy template literal tag function that returns the raw string that was passed to it.
 * Mocks the gql tag provided by the graphql-tag module and the graphql tag provided by the react-relay module.
 * Usage of this tag allows IDEs and prettier to detect GraphQL query strings and provide syntax highlighting and code formatting.
 */
const gql = String.raw

/**
 * Query documents for testing query limits against the bookshop-graphql model.
 * Uses the self-referencing to-one association Genres.parent, so arbitrarily deep documents are valid.
 */
const limitsQueries = {
  // Each fragment selects the next fragment twice under different aliases,
  // so the expanded document contains 2^levels paths while the document itself grows linearly
  fragmentBomb: levels => {
    let query = '{ AdminService { Genres { nodes { ...F0 } } } }\n'
    for (let i = 0; i < levels; i++)
      query += `fragment F${i} on AdminService_Genres { a: parent { ...F${i + 1} } b: parent { ...F${i + 1} } }\n`
    return query + `fragment F${levels} on AdminService_Genres { ID }`
  },
  // AdminService, Genres, nodes and ID account for 4 levels of depth
  nested: depth =>
    `{ AdminService { Genres { nodes { ${'parent { '.repeat(depth - 4)}ID${' }'.repeat(depth - 4)} } } } }`,
  // Each alias reads the entity separately
  aliases: count =>
    `{ AdminService { ${Array.from({ length: count }, (_, i) => `a${i}: Genres(top: 1) { nodes { ID } }`).join(' ')} } }`,
  // Follows Authors.books and Books.author back and forth, so each level reads the books of all authors again
  nestedToMany: levels =>
    `{ AdminService { Authors { nodes { books { nodes { ${'author { books { nodes { '.repeat(levels - 1)}title${' } } }'.repeat(levels - 1)} } } } } } }`
}

module.exports = { SCHEMAS_DIR, fakeInfoObject, gql, limitsQueries }
