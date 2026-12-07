import {defaults, identity, isFunction, isEmpty} from "lodash";
import {common, motherCalculations} from "avni-health-modules";
import * as models from "openchs-models";
import api from "./api";
import cache from "./cache";
import {getUploadUserToken} from "./AuthService";

class RuleService {
    constructor() {
        this.cache = {};
    }

    async getApplicableRules(caller, entityUuid, ruleType, ruledEntityType) {
        console.debug("RuleService",
            `Getting Rules of Type ${ruleType} for ${ruledEntityType} - ${entityUuid}`);
        const rules = await this._getRules(caller);
        const matchingRules = rules
            .map(identity)
            .filter(rule =>
                rule.voided === false && rule.type === ruleType &&
                rule.entity.uuid === entityUuid && rule.entity.type === ruledEntityType);
        return this._getRuleFunctions(caller, matchingRules);
    }

    async _getRuleFunctions(caller, rules = []) {
        if (isEmpty(rules)) return [];
        const allRules = await this._getRuleFunctionsFromBundle(caller);
        return defaults(rules, [])
            .filter(ar => isFunction(allRules[ar.fnName]) && isFunction(allRules[ar.fnName].exec))
            .map(ar => ({...ar, fn: allRules[ar.fnName]}));
    }

    async _getRuleFunctionsFromBundle(caller = {}) {
        // The organisation is the request's own, read before any await, so the bundle is stored under
        // the organisation it was fetched for. Without one there is nothing safe to key it on.
        const orgUuid = caller.organisationUuid;
        let result = orgUuid && cache[orgUuid];
        if (result) {
            console.debug("RuleService", "Cache hit successful");
            return result;
        } else {
            console.debug("RuleService", "Cache hit unsuccessful");
            const token = await getUploadUserToken();
            let bundleCode = await api.getLegacyRulesBundle(caller, token);
            let ruleServiceLibraryInterfaceForSharingModules = {
                log: console.log,
                common: common,
                motherCalculations: motherCalculations,
                models: models
            };
            let wrappedCode = `
                ${bundleCode}
                rulesConfig;
            `;
            const bundle = eval(wrappedCode);
            if (orgUuid) cache[orgUuid] = bundle;
            return bundle;
        }
    }

    async _getRules(caller) {
        const token = await getUploadUserToken();
        let newVar = await api.getLegacyRules(caller, token);
        return newVar;
    }
}

let ruleService = new RuleService();
export default ruleService;
