/*
 * @telflo/login: how the telflo CLI and the MCP server sign in. The stored
 * credentials (`telflo login` writes them), the environment's token
 * (TELFLO_TOKEN with TELFLO_SERVER, TELFLO_ORG), the HTTPS rule for a
 * server, and the organization a login's requests name. It makes no
 * request: a tool hands it the token's /whoami where it needs one. Every
 * refusal is a LoginError in fixed words. Private: each tool bundles it.
 */

export { LoginError, type LoginErrorKind } from "./errors.js";
export { canonicalIdOf, requireId } from "./ids.js";
export {
  chooseServer,
  namedServer,
  NO_SERVER_MESSAGE,
  SERVER_NOT_A_URL_MESSAGE,
  SERVER_NOT_AN_ORIGIN_MESSAGE,
  SERVER_NOT_HTTPS_MESSAGE,
  serverOrigin,
} from "./server.js";
export {
  configDir,
  CREDENTIALS_VERSION,
  credentialsPath,
  deleteCredentials,
  FILE_SHARED_MESSAGE,
  FOLDER_SHARED_MESSAGE,
  loadCredentials,
  NOT_A_FILE_MESSAGE,
  saveCredentials,
  storedServer,
  TOKEN_PATTERN,
  type Credentials,
  type TokenKind,
} from "./credentials.js";
export {
  ENVIRONMENT_TOKEN_MALFORMED_MESSAGE,
  NOT_LOGGED_IN_MESSAGE,
  organizationFromEnvironment,
  organizationOf,
  OTHER_SERVER_MESSAGE,
  PERSON_ORGANIZATION_NEEDED_MESSAGE,
  requireLogin,
  resolveLogin,
  SERVICE_ACCOUNT_ORGANIZATION_MESSAGE,
  type AskTokenKind,
  type Login,
  type LoginSource,
} from "./login.js";
