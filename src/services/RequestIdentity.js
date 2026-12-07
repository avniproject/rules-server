import {AUTH_TOKEN_HEADER, ORGANISATION_UUID_HEADER, USER_NAME_HEADER} from "../controllers/UserHeaders";

// Who a request runs as. It travels with the request, never through axios.defaults: two requests in
// flight at once must not see each other's organisation or login.
export const requestIdentityFrom = (req) => Object.freeze({
    userName: req.get(USER_NAME_HEADER),
    authToken: req.get(AUTH_TOKEN_HEADER),
    organisationUuid: req.get(ORGANISATION_UUID_HEADER),
});

// Headers for a call to avni-server on behalf of the request. A token passed in (the upload user's)
// replaces the caller's login; the organisation and user name stay the caller's.
export const headersFor = (identity = {}, token) => {
    const headers = {};
    const authToken = token || identity.authToken;
    if (identity.userName) headers[USER_NAME_HEADER] = identity.userName;
    if (authToken) headers[AUTH_TOKEN_HEADER] = authToken;
    if (identity.organisationUuid) headers[ORGANISATION_UUID_HEADER] = identity.organisationUuid;
    return headers;
};
