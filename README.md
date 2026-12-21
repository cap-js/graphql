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
| `cost` | `100000000` | Maximum estimated cost, i.e. the number of fields in the response if every connection returned a full page. Prevents nested to-many selections from multiplying into huge responses. See [Estimated Cost](#estimated-cost). |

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
Schemas that are not served by the adapter, e.g. generated via `generateSchema4`, are only checked against the default `depth`, `aliases` and `fields` limits, not the estimated cost.

### Estimated Cost

Every field costs 1, and the fields within `nodes` count once for every item of the connection's page. The page size is the connection's `top` argument if that is a positive integer, and otherwise the page size of the entity, determined like in the runtime from `@cds.query.limit` of the entity, of the service, or `cds.query.limit` (`default`, else `max`, else `1000`). Like in the runtime, `top` of the entities directly below a service is capped at their `max`, whereas `top` of nested to-many associations is not capped. As the runtime does not page nested to-many associations, their page size is an assumption rather than a bound, and is at least the page size of `cds.query.limit`: the estimate assumes that a to-many association has at most a page of targets per source, e.g. 1000. For associations with more targets, page them with `top` or lower the limit. List results of mutations, i.e. of `create` and `update`, count once for every item of such a page. A `top` passed as a variable is resolved with the variables of the request, or its default value, during validation. Only the operation that is executed is checked, or all operations of the document if no operation name is given. Filters are not taken into account, as the estimate does not depend on the data. Likewise, fields excluded via `@skip` or `@include` count as if they were selected. Nested connections multiply, for example:

```graphql
{
  AdminService {
    Authors {           # 1000 authors
      nodes {
        name            # 1000 * 1
        books {         # 1000 * 1000 books
          nodes { title }
        }
      }
    }
  }
}
```

With the default page size of `1000`, the default maximum cost admits a root connection with one nested to-many level, both without `top`, and rejects a second nested level, such as `Authors { nodes { books { nodes { author { books { nodes { title } } } } } } }` with an estimated cost of about 2·10^9. Paging the connections with a literal `top`, e.g. `books(top: 10)`, lowers the estimated cost accordingly. To admit deeper unpaged queries, raise the limit:

```json
{
  "cds": {
    "protocols": {
      "graphql": { "limits": { "cost": 10000000000 } }
    }
  }
}
```

Lists of the introspection schema depend on the size of the schema instead of a page size: `__Schema.types` and `__Schema.directives` count once for every type and directive of the schema, and `fields`, `inputFields`, `enumValues`, `interfaces`, `possibleTypes` and `args` count once for the average number of such items below `__Schema.types`, which reads them for all types, and once for their largest number elsewhere, e.g. below `__type` or the `type` of a field. The standard introspection query, as used by GraphiQL, has an estimated cost of about 10^5 for a schema with 140 types, and of about 10^7 for 500 entities with 50 elements each.

### Errors

A query that exceeds a limit is rejected with a validation error whose `extensions.code` identifies the limit: `QUERY_LIMIT_DEPTH`, `QUERY_LIMIT_ALIASES`, `QUERY_LIMIT_FIELDS` or `QUERY_LIMIT_COST`. With `Accept: application/graphql-response+json`, the response has status `400`. The code is also included in production, so that the exceeded limit can be identified without the query.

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

## Limitations

- **Actions** and functions are not yet supported.
- **CDS annotations** like `@readonly` aren’t considered during schema generation.
- **Cursor-based Pagination** &ndash; we currently support offset-based pagination, and will add cursor-based pagination going forward. While we intend to support both variants then, it is not guaranteed that we can do so without breaking changes to current behaviour.
- **Extensions** are not yet considered.

## Support, Feedback, Contributing

This project is open to feature requests/suggestions, bug reports etc. via [GitHub issues](https://github.com/cap-js/graphql/issues). Contribution and feedback are encouraged and always welcome. For more information about how to contribute, the project structure, as well as additional contribution information, see our [Contribution Guidelines](CONTRIBUTING.md).

## Code of Conduct

We as members, contributors, and leaders pledge to make participation in our community a harassment-free experience for everyone. By participating in this project, you agree to abide by its [Code of Conduct](CODE_OF_CONDUCT.md) at all times.

## Licensing

Copyright 2022 SAP SE or an SAP affiliate company and cap-js/graphql contributors. Please see our [LICENSE](LICENSE) for copyright and license information. Detailed information including third-party components and their licensing/copyright information is available [via the REUSE tool](https://api.reuse.software/info/github.com/cap-js/graphql).
