import api from "./api";
import {map} from 'lodash';
import {mapIndividual} from "../models/individualModel";

const notSupportedMessage = "Method not supported.";

// Rules reach avni-server through params.services.individualService, so each request gets its own
// instance carrying that request's organisation and login.
class IndividualService {

    constructor(identity) {
        this.identity = identity;
    }

    getSubjectsInLocation(addressLevel, subjectTypeName) {
       return api.getSubjects(this.identity, addressLevel.uuid, subjectTypeName)
           .then(subjects => map(subjects, subject => mapIndividual(subject)));
    }

    getSubjectByUUID(uuid) {
        return api.getSubjectByUUID(this.identity, uuid);
    }

    findAllSubjectsWithMobileNumberForType(mobileNumber, subjectTypeUUID) {
        throw Error(notSupportedMessage);
    }

}

export const individualServiceFor = (identity) => new IndividualService(identity);
