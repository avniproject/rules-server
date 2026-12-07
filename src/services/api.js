import axios from "axios";
import {get} from "lodash";
import {headersFor} from "./RequestIdentity";

const BASE_URL = "http://localhost:8021";

export default {
    getLegacyRulesBundle: (identity, token) =>
        axios
            .get(BASE_URL + "/ruleDependency/search/lastModified?lastModifiedDateTime=1900-01-01T00:00:00.000Z&size=1000", withHeaders(identity, token))
            .then(response => get(response, "data._embedded.ruleDependency[0].code")),
    getLegacyRules: (identity, token) =>
        axios
            .get(BASE_URL + "/rule/search/lastModified?lastModifiedDateTime=1900-01-01T00:00:00.000Z&size=1000", withHeaders(identity, token))
            .then(response => get(response, "data._embedded.rule")),
    getSubjects: (identity, addressLevelUUID, subjectTypeName) =>
        axios
            .get(BASE_URL + `/subject/search?addressLevelUUID=${addressLevelUUID}&subjectTypeName=${subjectTypeName}`, withHeaders(identity))
            .then(response => get(response, 'data')),
    getSubjectByUUID: (identity, uuid) =>
        axios
            .get(BASE_URL + `/web/individual/${uuid}`, withHeaders(identity))
            .then(response => get(response, 'data')),
    getCognitoDetails: () => axios.get(`${BASE_URL}/cognito-details`, {
        headers: {
            "AUTH-TOKEN": "",
        }
    }).then(res => res.data),
    uploadToS3: (identity, url, oldValue, token) =>
        axios.get(`${BASE_URL}/upload/media?url=${Buffer.from(url).toString('base64')}&oldValue=${oldValue}`, withHeaders(identity, token))
            .then(res => res.data),
    getSubjectOrLocationObsValue: (identity, entityType, ids, formElementUuid, token) =>
        axios.get(`${BASE_URL}/upload?type=${entityType}&ids=${ids}&formElementUuid=${formElementUuid}`, withHeaders(identity, token)).then(res => res.data)
};


// Every call names its own headers; nothing is read from axios.defaults.
const withHeaders = (identity, token) => ({headers: headersFor(identity, token)});
