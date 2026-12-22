const cds = require('@sap/cds')
const { NoSchemaIntrospectionCustomRule, validate, execute } = require('graphql')
// NODE_ENV=production or a production profile, as for GraphiQL
if (cds.env.profiles.some(p => p === 'production' || p === 'prod')) Object.assign(cds.env.protocols.graphql, {
  validationRules: [NoSchemaIntrospectionCustomRule],
  validate: (schema, document, rules) => validate(schema, document, rules, { hideSuggestions: true }),
  execute: args => execute({ ...args, hideSuggestions: true }) // for values of variables
})
module.exports = cds.server
