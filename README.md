[![REUSE status](https://api.reuse.software/badge/github.com/cap-js/graphql)](https://api.reuse.software/info/github.com/cap-js/graphql)

# CDS protocol adapter for GraphQL

## About this project

A GraphQL protocol adapter for [SAP Cloud Application Programming Model](https://cap.cloud.sap) Node.js.
This adapter generically generates a GraphQL schema for the models of an application and serves an endpoint that allows you to query your services using the GraphQL query language.

_**WARNING:** This package is in an early general availability state. This means that it is generally available, with stable APIs unless otherwise indicated, and you can use it for production. However, please note the [current limitations](#limitations) listed below._

## Requirements and Setup

1. Simply add the GraphQL adapter to your project using `npm`:
   ```js
   npm add @cap-js/graphql
   ```

> This command will set up the GraphQL plug-in with the `@sap/cds` runtime. It enables the new [middlewares architecture](https://cap.cloud.sap/docs/node.js/middlewares) in Node.js and registers a GraphQL endpoint at `/graphql` serving all CRUD requests for the application services found in your model.
  
2. Annotate the services you want to serve, e.g. using `@graphql` or `@protocol: 'graphql'`.

3. Run your server as usual, e.g. using `cds watch`.
> The runtime will serve all annotated services via GraphQL at the default configured endpoint.

## Query Limits

To protect the server from expensive queries, the GraphQL adapter rejects queries that exceed the following limits with a validation error, before any of the query is executed:

| Limit | Default | Description |
|---|---|---|
| `depth` | `20` | Maximum nesting depth of fields. Fragment spreads and inline fragments do not add depth themselves, but count with the depth of the fields they contain. |
| `aliases` | `100` | Maximum number of aliased fields, counted after fragments are expanded. Every aliased entity is read separately. |
| `fields` | `1000` | Maximum number of fields, counted after fragments are expanded, i.e. a fragment's fields count once for every spread. Prevents small documents from expanding to huge queries through nested fragments. |

The defaults leave room for the standard introspection query, which has a depth of 15 and about 230 fields.
You can adjust each limit, or disable it by setting it to `false`:

```jsonc
{
  "cds": {
    "protocols": {
      "graphql": {
        "limits": {
          "depth": 25,
          "aliases": false // disable this limit
        }
      }
    }
  }
}
```

Limits that are not configured keep their default. Setting `"limits": false` disables all limits, which is not recommended for endpoints that are reachable by untrusted clients.
Only `false` disables a limit. Other values that are not positive integers, such as `0` or `null`, and unknown limit names cause an error at server startup.

## GraphiQL

In development, a [GraphiQL](https://github.com/graphql/graphiql) IDE is served at the GraphQL endpoint for `GET` requests without a `query` parameter. Like the CAP index page, it is disabled in production (`NODE_ENV=production`, or a `production` or `prod` profile in `CDS_ENV`). To enable it in production anyway, or to disable it in development, set the `graphiql` option:

```json
{
  "cds": {
    "protocols": {
      "graphql": { "graphiql": true }
    }
  }
}
```

GraphiQL loads its assets from `unpkg.com` with pinned versions and subresource integrity, and its page is served with a restrictive, nonce-based Content Security Policy.

## Roles

The roles required by a service are checked as for OData and REST: `@requires`, or else the roles in `@restrict`, and with `NODE_ENV=production` `authenticated-user` for services without either, unless `cds.requires.auth.restrict_all_services` is `false`. As one endpoint serves all services, the roles are checked for each service queried in an operation. Users lacking them get an error with code `401` or `403` for that service, and the data of the other services. If every service requires roles, requests of users lacking all of them are rejected with status `401` or `403` before the operation is executed.

The schema, and therefore introspection, covers all services. Every user who passes the endpoint's check can introspect the whole schema, including the services they can't access: all users if some services can be accessed without roles, else all users with the roles of at least one service. Validation errors can also suggest names from the schema, such as `Did you mean "AdminService"?`. To prevent both, disable introspection and suggestions in production, for example in a custom `server.js`. The `hideSuggestions` option requires `graphql` 17, which this package depends on.

```js
const cds = require('@sap/cds')
const { NoSchemaIntrospectionCustomRule, validate, execute } = require('graphql')
// NODE_ENV=production or a production profile, as for GraphiQL
if (cds.env.profiles.some(p => p === 'production' || p === 'prod')) Object.assign(cds.env.protocols.graphql, {
  validationRules: [NoSchemaIntrospectionCustomRule],
  validate: (schema, document, rules) => validate(schema, document, rules, { hideSuggestions: true }),
  execute: args => execute({ ...args, hideSuggestions: true }) // for values of variables
})
module.exports = cds.server
```

The roles are checked by the resolvers of the schema that the adapter generates. If you configure a custom `schema`, its resolvers need to check the roles of the services they access. For the check before execution, the services among the root fields of a custom `schema` count. If there are none, for example as the fields aren't named after services, or if `schema` is a function, which is only called after the check, all served services count instead.

## Limitations

- **Actions** and functions are not yet supported.
- **CDS annotations** like `@readonly` aren’t considered during schema generation.
- **Cursor-based Pagination** &ndash; we currently support offset-based pagination, and will add cursor-based pagination going forward. While we intend to support both variants then, it is not guaranteed that we can do so without breaking changes to current behaviour.
- **Extensions** are not yet considered.
- **Request body size** &ndash; all services are served on a single endpoint, so the body size limit is `cds.server.body_parser.limit`. The `@cds.server.body_parser.limit` annotation of a service has no effect on GraphQL requests.

## Support, Feedback, Contributing

This project is open to feature requests/suggestions, bug reports etc. via [GitHub issues](https://github.com/cap-js/graphql/issues). Contribution and feedback are encouraged and always welcome. For more information about how to contribute, the project structure, as well as additional contribution information, see our [Contribution Guidelines](CONTRIBUTING.md).

## Code of Conduct

We as members, contributors, and leaders pledge to make participation in our community a harassment-free experience for everyone. By participating in this project, you agree to abide by its [Code of Conduct](CODE_OF_CONDUCT.md) at all times.

## Licensing

Copyright 2022 SAP SE or an SAP affiliate company and cap-js/graphql contributors. Please see our [LICENSE](LICENSE) for copyright and license information. Detailed information including third-party components and their licensing/copyright information is available [via the REUSE tool](https://api.reuse.software/info/github.com/cap-js/graphql).
