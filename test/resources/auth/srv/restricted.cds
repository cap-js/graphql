using {sap.cap.graphql.auth as my} from '../db/schema';

@graphql
service RequiresService @(requires: 'admin') {
  entity Books as projection on my.Books;
}

@graphql
service RestrictService @(restrict: [{grant: '*', to: 'admin'}]) {
  entity Books as projection on my.Books;
}

@graphql
service InternalService @(requires: 'internal-user') {
  entity Books as projection on my.Books;
}
