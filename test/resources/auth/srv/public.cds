using {sap.cap.graphql.auth as my} from '../db/schema';

@graphql
service PublicService {
  entity Books as projection on my.Books;
}
