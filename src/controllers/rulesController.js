import {
    executeEligibilityCheckRule,
    executeRule,
    executeSummaryRule,
    executeMessagingRule,
} from '../RuleExecutor';
import {ORGANISATION_UUID_HEADER} from "./UserHeaders";
import cache from "../services/cache";
import {requestIdentityFrom} from "../services/RequestIdentity";
import {BuildObservations} from "../observationBuilder/BuildObservations";
import {setupCognitoDetails, setUploadUser} from "../services/AuthService";
import {get} from 'lodash';

const delegateTo = (fn) => async (req, res, next) => {
    try {
        const identity = identityOf(req);
        await setupCognitoDetails();
        const ruleResponse = await fn(req.body, identity);
        ruleResponse.status = "success";
        res.status(200).json(ruleResponse);
    } catch (err) {
        catchRuleError(err, res);
    }
}

// An axios error carries the request it failed on, headers and AUTH-TOKEN included, so only its stack
// (or message) is logged, never the error object.
const loggable = (err) => get(err, 'stack') || get(err, 'message') || String(err);

function catchRuleError(err, res) {
    console.warn("rulesController", "catchRuleError", loggable(err));
    res.status(222)
        .json({
            status: 'failure',
            error: {
                message: err.message,
                stack: err.stack
            }
        })
}

export const cleanRulesCache = async (req, res, next) => {
    const orgUuid = req.get(ORGANISATION_UUID_HEADER);
    if (!orgUuid) {
        res.status(400).send(`No ${ORGANISATION_UUID_HEADER} header: nothing was cleaned`);
        return;
    }
    delete cache[orgUuid];
    res.status(200).send('Cleaned the rules bundle cache');
}

// The caller's organisation and login stay with this request (avniproject/rules-server#44). The login
// is never logged: whoever reads the log could act as the user while it is valid.
const identityOf = (req) => {
    const identity = requestIdentityFrom(req);
    console.debug(`Headers from req: ${identity.userName} ${identity.organisationUuid}`);
    return identity;
}


export const buildObservationAndRunRules = async (req, res, next) => {
    try {
        const identity = identityOf(req);
        await setUploadUser();
        const responseContract = await BuildObservations(req.body, identity);
        res.status(200).json(responseContract);
    } catch (err) {
        console.error("rulesController", "buildObservationAndRunRules", loggable(err));
        res.status(222)
            .json({
                errors: [`Error in rule server. Message: "${get(err, 'message')}", Stack: "${get(err, 'stack')}"`]
            })
    }
};

export const getStatus = async function(req, res, next) {
    console.debug("Getting status");
    res.status(200).send('Rule server is up and running with upload user as: ' + process.env.OPENCHS_UPLOAD_USER_USER_NAME);
}

export const rulesController = delegateTo(executeRule);
export const summary = delegateTo(executeSummaryRule);
export const messagingResponse = delegateTo(executeMessagingRule);
export const encounterEligibility = delegateTo(executeEligibilityCheckRule);
