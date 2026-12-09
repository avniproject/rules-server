import * as rulesConfig from 'rules-config';
import lodash, {forEach, get, isEmpty, isNil, reject, sortBy} from 'lodash';
import moment from 'moment';
import {common, motherCalculations, RuleRegistry} from "avni-health-modules";
import evalRule from "./evalRule";
import ruleService from "./RuleService";
import {individualServiceFor} from "./IndividualService";
import {FormElementStatus} from "openchs-models";
import {loggable} from "./loggable";

const removeStrictFromRuleCode = (rule) => isNil(rule) ? "" : rule.replace(/"use strict";|'use strict';/ig, '');

function isEmptyValues(value) {
    return value === undefined || value === null || (typeof value === 'object' && Object.keys(value).length === 0 )|| (typeof value === 'string' && value.trim().length === 0);
}

export const trimDecisionsMap = (decisionsMap) => {
    const trimmedDecisions = {};
    forEach(decisionsMap, (decisions, decisionType) => {
        trimmedDecisions[decisionType] = reject(reject(decisions, isEmpty), (d) => isEmptyValues(d.value));
    });
    return trimmedDecisions;
};

const servicesFor = (context = {}) => ({
    individualService: individualServiceFor(context.identity),
});

function getImports() {
    return {rulesConfig, common, lodash, moment, motherCalculations, log: console.log};
}

const ruleContext = (context = {}) => ({
    user: context.user,
    myUserGroups: context.myUserGroups || [],
});

export const decisionRule = async (rule, entity, context) => {
    const defaultDecisions = {
        "enrolmentDecisions": [],
        "encounterDecisions": [],
        "registrationDecisions": []
    };
    const entityName = get(entity, "constructor.schema.name");
    const code = removeStrictFromRuleCode(rule.decisionCode);
    const rulesFromTheBundle = await getAllRuleItemsFor(rule.formUuid, "Decision", "Form", context);
    if (!_.isEmpty(_.trim(code))) {
        const ruleFunc = evalRule(code);
        const ruleDecisions = ruleFunc({
            params: {decisions: defaultDecisions, entity, common, motherCalculations, services: servicesFor(context), ...ruleContext(context)},
            imports: getImports()
        });
        return trimDecisionsMap(ruleDecisions);
    } else if (!_.isEmpty(rulesFromTheBundle)) {
        const decisionsMap = rulesFromTheBundle.reduce((decisions, rule) => {
            return runRuleAndSaveFailure(rule, entityName, entity, decisions, new Date());
        }, defaultDecisions);
        return trimDecisionsMap(decisionsMap);
    }
    return defaultDecisions;
};

export const visitScheduleRule = async (rule, entity, scheduledVisits, context) => {
    const entityName = get(entity, "constructor.schema.name");
    const code = removeStrictFromRuleCode(rule.visitScheduleCode);
    const rulesFromTheBundle = await getAllRuleItemsFor(rule.formUuid, "VisitSchedule", "Form", context);

    if (!isEmpty(lodash.trim(code))) {
        const ruleFunc = evalRule(code);
        return ruleFunc({
            params: {visitSchedule: scheduledVisits, entity, common, motherCalculations, services: servicesFor(context), ...ruleContext(context)},
            imports: getImports()
        });
    } else if (!isEmpty(rulesFromTheBundle)) {
        const nextVisits = rulesFromTheBundle
            .reduce((schedule, rule) => {
                console.info(`RuleEvaluationService`, `Executing Rule: ${rule.name} Class: ${rule.fnName}`);
                return runRuleAndSaveFailure(rule, entityName, entity, schedule);
            }, scheduledVisits);
        console.debug("RuleEvaluationService - Next Visits", nextVisits);
        return nextVisits;
    }
    // No rule: nothing is scheduled. scheduledVisits are the visits already scheduled, passed in for a rule to
    // read; returning them would make the Data Entry App list and save them again (rules-server#45).
    return [];
};

export const checkListRule = async (rule, entity, checklistDetails, context) => {
    const entityName = get(entity, "constructor.schema.name");
    const code = removeStrictFromRuleCode(rule.checklistCode);
    const rulesFromTheBundle = await getAllRuleItemsFor(rule.formUuid, "Checklists", "Form", context);

    if (!isEmpty(code)) {
        const ruleFunc = evalRule(code);
        return ruleFunc({
            params: {checklistDetails: checklistDetails, entity, common, motherCalculations, services: servicesFor(context), ...ruleContext(context)},
            imports: getImports()
        });
    } else if (!isEmpty(rulesFromTheBundle)) {
        return rulesFromTheBundle
            .reduce((checklists, rule) => runRuleAndSaveFailure(rule, entityName, entity, checklistDetails), []);
    }
    return [];
};

export const programSummaryRule = async (rule, entity, context) => {
    const entityName = get(entity, "constructor.schema.name");
    const code = removeStrictFromRuleCode(rule.programSummaryCode);
    const rulesFromTheBundle = await getAllRuleItemsFor(rule.formUuid, "EnrolmentSummary", "Program", context);
    if (!isEmpty(code)) {
        const ruleFunc = evalRule(code);
        return ruleFunc({
            params: {summaries: [], programEnrolment: entity, services: servicesFor(context), ...ruleContext(context)},
            imports: getImports()
        });
    } else if (!isEmpty(rulesFromTheBundle)) {
        return rulesFromTheBundle
            .reduce((summaries, rule) => runRuleAndSaveFailure(rule, entityName, entity, summaries, new Date()), []);
    }
    return [];
};

export const subjectSummaryRule = async (rule, entity, context) => {
    const code = removeStrictFromRuleCode(rule.subjectSummaryCode);
    if (!isEmpty(code)) {
        const ruleFunc = evalRule(code);
        return ruleFunc({
            params: {summaries: [], individual: entity, services: servicesFor(context), ...ruleContext(context)},
            imports: getImports()
        });
    }
    return [];
};

const maxErrorMessageLength = 500;
const maxErrorStackLength = 4000;

const cutText = (text, maxLength) => {
    const characters = Array.from(text);
    return characters.length > maxLength ? `${characters.slice(0, maxLength).join("")}...` : text;
};

const describeThrownValue = (value) => {
    try {
        if (value instanceof Error || !_.isObject(value)) return String(value);
        const json = JSON.stringify(value);
        return _.isPlainObject(value) || _.isArray(value) || json !== "{}" ? json : String(value);
    } catch (e) {
        return "Rule threw a value that cannot be converted to text";
    }
};

const textOrDescription = (text, thrownValue) => _.isString(text) && text !== "" ? text : describeThrownValue(thrownValue);

export const isEligibleForEntityType = async (individual, entityType, bundleRuleParams, context) => {
    let eligible = true;
    if (!_.isNil(entityType.entityEligibilityCheckRule) && !_.isEmpty(_.trim(entityType.entityEligibilityCheckRule))) {
        try {
            const code = removeStrictFromRuleCode(entityType.entityEligibilityCheckRule);
            const ruleFunc = eval(code);
            eligible = ruleFunc({
                params: {entity: individual, services: servicesFor(context), ...ruleContext(context)},
                imports: getImports()
            });
        } catch (err) {
            // Same as mobile: a rule that throws leaves the type eligible. The error goes back so the server can record it.
            console.log("Eligibility rule failed for", entityType.uuid, entityType.name, loggable(err));
            return {
                "isEligible": true,
                "typeUUID": entityType.uuid,
                "error": {
                    message: cutText(textOrDescription(_.get(err, "message"), err), maxErrorMessageLength),
                    stack: cutText(textOrDescription(_.get(err, "stack"), err), maxErrorStackLength)
                }
            };
        }
    } else {
        const rulesFromTheBundle = await getAllRuleItemsFor(entityType.uuid, bundleRuleParams.ruleType, entityType, context);
        if (!_.isEmpty(rulesFromTheBundle)) {
            eligible = runRuleAndSaveFailure(_.last(rulesFromTheBundle), bundleRuleParams.entityName, {individual}, true);
        }
    }
    return {
        "isEligible": eligible,
        "typeUUID": entityType.uuid,
    };
};

export const messagingRule = async (rule, entity, context) => {
    const code = removeStrictFromRuleCode(rule);
    const ruleFunc = eval(code);
    const response = ruleFunc({
        params: {entity, ...ruleContext(context)},
        imports: getImports()
    });
    return response;
}

const getAllRuleItemsFor = async (entityUuid, type, entityType, context = {}) => {
    const applicableRules = RuleRegistry.getRulesFor(entityUuid, type, entityType); //Core module rules
    const additionalRules = await ruleService.getApplicableRules(context.identity, entityUuid, type, entityType);
    return sortBy(applicableRules.concat(additionalRules), r => r.executionOrder);
};

const runRuleAndSaveFailure = (rule, entityName, entity, ruleTypeValue, config, context) => {
    try {
        if (entityName === "WorkList") {
            ruleTypeValue = entity;
            return rule.fn.exec(entity, context);
        } else {
            return _.isNil(context)
                ? rule.fn.exec(entity, ruleTypeValue, config)
                : rule.fn.exec(entity, ruleTypeValue, context, config);
        }
    } catch (error) {
        console.error("Rule-Failure", `Rule failed: ${rule.name}, uuid: ${rule.uuid}`);
        return ruleTypeValue;
    }
};

const runFormElementGroupRule = (formElementGroup, entity, context) => {
    if (_.isNil(formElementGroup.rule) || _.isEmpty(_.trim(formElementGroup.rule))) {
        return formElementGroup
            .getFormElements()
            .map(formElement => new FormElementStatus(formElement.uuid, true, undefined));
    }
    try {
        const ruleFunc = eval(formElementGroup.rule);
        return ruleFunc({
            params: {formElementGroup, entity, services: servicesFor(context), ...ruleContext(context)},
            imports: getImports()
        });
    } catch (e) {
        console.error(
            `Rule-Failure for formElement group name: ${formElementGroup.name} Error message : ${e}`
        );
    }
};

const getTheChildFormElementStatues = (childFormElement, entity, context) => {
    const parentFormElement = childFormElement.getParentFormElement();
    const questionGroupObservations = entity.findObservation(parentFormElement.concept.uuid);
    const questionGroupObs = questionGroupObservations && questionGroupObservations.getValueWrapper();
    const size = questionGroupObs ? questionGroupObs.size() : 1;
    return _.range(size)
        .map(questionGroupIndex => {
            const formElementStatus = runFormElementStatusRule(childFormElement, entity, questionGroupIndex, context);
            formElementStatus.addQuestionGroupInformation(questionGroupIndex, childFormElement.groupUuid);
            return formElementStatus;
        })
        .filter(fs => !_.isNil(fs))
        .reduce((all, curr) => all.concat(curr), [])
};

export const getFormElementsStatuses = (entity, formElementGroup, context) => {
    if ([entity, formElementGroup].some(_.isEmpty)) return [];
    const formElementsWithRules = formElementGroup
        .getFormElements()
        .filter(formElement => !_.isNil(formElement.rule) && !_.isEmpty(_.trim(formElement.rule)));
    const formElementStatusAfterGroupRule = runFormElementGroupRule(formElementGroup, entity, context);
    const visibleFormElementsUUIDs = _.filter(formElementStatusAfterGroupRule, ({visibility}) => visibility === true).map(({uuid}) => uuid);
    const applicableFormElements = formElementsWithRules
        .filter((fe) => _.includes(visibleFormElementsUUIDs, fe.uuid));
    if (!_.isEmpty(formElementsWithRules) && !_.isEmpty(visibleFormElementsUUIDs)) {
        let formElementStatuses = applicableFormElements
            .map(formElement => {
                if (formElement.groupUuid) {
                    return getTheChildFormElementStatues(formElement, entity, context);
                }
                return runFormElementStatusRule(formElement, entity, undefined, context);
            })
            .filter(fs => !_.isNil(fs))
            .reduce((all, curr) => all.concat(curr), formElementStatusAfterGroupRule)
            .reduce((acc, fs) => acc.set(`${fs.uuid}-${fs.questionGroupIndex || 0}`, fs), new Map())
            .values();
        return [...formElementStatuses];
    }
    return formElementStatusAfterGroupRule;
};

const runFormElementStatusRule = (formElement, entity, questionGroupIndex, context) => {
    try {
        const ruleFunc = eval(formElement.rule);
        return ruleFunc({
            params: {formElement, entity, questionGroupIndex, services: servicesFor(context), ...ruleContext(context)},
            imports: getImports()
        });
    } catch (e) {
        console.error(
            `Rule-Failure for formElement name: ${formElement.name} Error message: ${
                e.message
            } stack: ${e.stack}`
        );
        return null;
    }
};
