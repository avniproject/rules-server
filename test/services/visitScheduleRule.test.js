import {executeRule} from "../../src/RuleExecutor";
import {visitScheduleRule} from "../../src/services/RuleEvalService";
import ruleService from "../../src/services/RuleService";

jest.mock("../../src/services/RuleService", () => ({
    __esModule: true,
    default: {getApplicableRules: jest.fn().mockResolvedValue([])}
}));
// The entity mappers are not under test here: hand the rule a plain object so each case stays about scheduling.
jest.mock("../../src/models/encounterModel", () => ({
    mapEncounter: (requestBody) => ({uuid: requestBody.uuid}),
    createEncounterType: jest.fn()
}));
jest.mock("../../src/models/programEncounterModel", () => ({
    mapProgramEncounter: (requestBody) => ({uuid: requestBody.uuid})
}));

// What avni-server sends as visitSchedules: the visits already scheduled for the subject or enrolment.
// Two of them share an encounter type, on different dates.
const existingScheduledVisits = () => [
    {name: "Home visit 1", encounterType: "Home visit", earliestDate: "2026-12-10T00:00:00.000Z", maxDate: "2026-12-15T00:00:00.000Z"},
    {name: "Home visit 2", encounterType: "Home visit", earliestDate: "2027-01-10T00:00:00.000Z", maxDate: "2027-01-15T00:00:00.000Z"},
    {name: "Growth check", encounterType: "Growth monitoring", earliestDate: "2026-12-20T00:00:00.000Z", maxDate: "2026-12-25T00:00:00.000Z"},
];

const request = (workFlowType, visitScheduleCode) => ({
    uuid: "1e5bd7e4-2b0c-4e5c-9a43-0b1c0c1b0a01",
    rule: {workFlowType, formUuid: "c3b4f3a2-6f0e-4f8f-9d25-5f5b8a7c1d02", visitScheduleCode, decisionCode: "", checklistCode: ""},
    visitSchedules: existingScheduledVisits(),
    checklistDetails: [],
});

const followUpRule = `"use strict";
({params, imports}) => [{name: "Follow up", encounterType: "Follow up", earliestDate: "2026-12-12T00:00:00.000Z", maxDate: "2026-12-14T00:00:00.000Z"}];`;

beforeEach(() => ruleService.getApplicableRules.mockResolvedValue([]));

describe("a form with no visit schedule rule schedules nothing", () => {
    ["Encounter", "ProgramEncounter"].forEach(workFlowType => {
        [undefined, null, "", "   ", "'use strict';"].forEach(visitScheduleCode => {
            test(`${workFlowType}, visit schedule code ${JSON.stringify(visitScheduleCode)}`, async () => {
                const response = await executeRule(request(workFlowType, visitScheduleCode));
                expect(response.visitSchedules).toEqual([]);
            });
        });
    });

    test("leaves the passed visits as they were", async () => {
        const scheduledVisits = existingScheduledVisits();
        await visitScheduleRule({formUuid: "f", visitScheduleCode: null}, {}, scheduledVisits, {});
        expect(scheduledVisits).toEqual(existingScheduledVisits());
    });
});

describe("a form with an inline visit schedule rule", () => {
    ["Encounter", "ProgramEncounter"].forEach(workFlowType => {
        test(`${workFlowType}: returns the rule's visits`, async () => {
            const response = await executeRule(request(workFlowType, followUpRule));
            expect(response.visitSchedules).toEqual([{
                name: "Follow up", encounterType: "Follow up",
                earliestDate: new Date("2026-12-12T00:00:00.000Z").getTime(),
                maxDate: new Date("2026-12-14T00:00:00.000Z").getTime()
            }]);
        });
    });

    test("still receives the existing visits as params.visitSchedule", async () => {
        const keepExisting = `({params}) => params.visitSchedule.map(v => v.name)`;
        const visits = await visitScheduleRule({formUuid: "f", visitScheduleCode: keepExisting}, {}, existingScheduledVisits(), {});
        expect(visits).toEqual(["Home visit 1", "Home visit 2", "Growth check"]);
    });
});

describe("a form with bundle (legacy) visit schedule rules", () => {
    test("reduces from the existing visits, as before", async () => {
        const seen = [];
        ruleService.getApplicableRules.mockResolvedValue([{
            name: "Legacy schedule", uuid: "legacy", executionOrder: 1,
            fn: {exec: (entity, schedule) => {
                seen.push(schedule.map(v => v.name));
                return schedule.concat([{name: "Legacy visit", encounterType: "Legacy", earliestDate: null, maxDate: null}]);
            }}
        }]);

        const visits = await visitScheduleRule({formUuid: "f", visitScheduleCode: null}, {}, existingScheduledVisits(), {});

        expect(seen).toEqual([["Home visit 1", "Home visit 2", "Growth check"]]);
        expect(visits.map(v => v.name)).toEqual(["Home visit 1", "Home visit 2", "Growth check", "Legacy visit"]);
    });
});
