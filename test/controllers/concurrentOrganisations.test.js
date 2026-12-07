// avniproject/rules-server#44: two organisations' requests in flight at once must not see each
// other's organisation or login. The first onward call (cognito details) is slow, and a second
// organisation's request arrives while the first is waiting on it, which is when the old shared
// axios.defaults headers were overwritten.
import axios from "axios";
import {getMockRes} from "@jest-mock/express";
import util from "util";
import {buildObservationAndRunRules, cleanRulesCache, encounterEligibility, rulesController, summary} from "../../src/controllers/rulesController";
import * as observationBuilder from "../../src/observationBuilder/BuildObservations";
import cognitoDetails from "../../src/services/CognitoDetails";
import cache from "../../src/services/cache";
import {loggable, logUnhandledRejection} from "../../src/services/loggable";

const FORM_UUID = "9d2f1a54-0b7e-4c33-9a51-6c1f3e2b7a10";

const individual = {
    uuid: "fdbbf07d-31f3-4752-a58e-cd0ef3c74e79",
    firstName: "maha",
    lastName: "asam",
    dateOfBirth: [2022, 10, 1],
    gender: {uuid: "ad7d1d14-54fd-45a2-86b7-ea329b744484", name: "Female"},
    registrationDate: [2022, 10, 19],
    lowestAddressLevel: {uuid: "9b4e6e5b-8335-4913-b398-097bd496a1ad", name: "Aldandi Village", level: 1},
    observations: [],
    voided: false,
    subjectType: {name: "student", uuid: "bd0cb293-39aa-4c5f-861f-3127e938ec8c", type: "Person", group: false, household: false, voided: false},
    enrolments: [],
    encounters: [],
    groups: []
};

const ORG_A = {"user-name": "user-a", "auth-token": "tok-A", "organisation-uuid": "ORG-A"};
const ORG_B = {"user-name": "user-b", "auth-token": "tok-B", "organisation-uuid": "ORG-B"};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const lowerKeys = (headers = {}) => Object.keys(headers).reduce((acc, k) => ({...acc, [k.toLowerCase()]: headers[k]}), {});

let calls;
let originalAdapter;

const respond = (config, data) => ({data, status: 200, statusText: "OK", headers: {}, config, request: {}});

// Stands in for avni-server: it answers each call from the headers that call carried.
const fakeAvniServer = async (config) => {
    const headers = lowerKeys(config.headers);
    const org = headers["organisation-uuid"];
    calls.push({url: config.url, org, token: headers["auth-token"], user: headers["user-name"]});
    if (config.url.includes("/cognito-details")) {
        await sleep(50);
        return respond(config, {poolId: "dummy", clientId: "dummy"});
    }
    if (config.url.includes("/web/individual/refused")) {
        // As axios rejects a 401: the error carries the request config, headers included.
        throw axiosError("Request failed with status code 401", config, 401);
    }
    if (config.url.includes("/web/individual/")) {
        return respond(config, {org, token: headers["auth-token"]});
    }
    if (config.url.includes("/rule/search")) {
        return respond(config, {
            _embedded: {
                rule: [{
                    uuid: `rule-${org}`, name: `rule-${org}`, voided: false, type: "Decision",
                    entity: {uuid: FORM_UUID, type: "Form"}, fnName: "OrgDecision", executionOrder: 1
                }]
            }
        });
    }
    if (config.url.includes("/ruleDependency/search")) {
        // A legacy bundle exports each rule as a class with a static exec.
        const code = `class OrgDecision {
            static exec(entity, decisions) {
                return Object.assign({}, decisions, {encounterDecisions: [{name: "Organisation", value: "${org}"}]});
            }
        }
        var rulesConfig = {OrgDecision};`;
        return respond(config, {_embedded: {ruleDependency: [{code}]}});
    }
    throw new Error(`Unexpected call ${config.url}`);
};

// The shape axios gives a refused call's error: the request config, headers included, rides on it.
const axiosError = (message, config, status) =>
    Object.assign(new Error(message), {config, request: {}, response: {status, config, data: {}}, isAxiosError: true});

// Logs as the real logger would print them: objects fully inspected, so a token inside one is seen.
const captureLogs = () => {
    const logged = [];
    ["log", "debug", "info", "warn", "error"].forEach(level =>
        jest.spyOn(console, level).mockImplementation((...args) =>
            logged.push(args.map(a => typeof a === "string" ? a : util.inspect(a, {depth: 6})).join(" "))));
    return logged;
};

const request = (headers, body) => ({body, get: (name) => headers[name.toLowerCase()]});

const run = async (handler, headers, body) => {
    const {res, next} = getMockRes({});
    await handler(request(headers, body), res, next);
    return res.json.mock.calls[0][0];
};

const overlap = async (handler, bodyFor) => {
    const first = run(handler, ORG_A, bodyFor(ORG_A));
    await sleep(10);
    const second = run(handler, ORG_B, bodyFor(ORG_B));
    return Promise.all([first, second]);
};

beforeEach(() => {
    calls = [];
    originalAdapter = axios.defaults.adapter;
    axios.defaults.adapter = fakeAvniServer;
    cognitoDetails.setDetails({poolId: "", clientId: ""});
    Object.keys(cache).forEach(k => delete cache[k]);
});

afterEach(() => {
    axios.defaults.adapter = originalAdapter;
    jest.restoreAllMocks();
});

const subjectLookupRule = {
    workFlowType: "SubjectSummary",
    subjectSummaryCode: "({params}) => params.services.individualService.getSubjectByUUID('s1')" +
        ".then(s => [{name: 'Seen as', value: s.org + '|' + s.token}])"
};

const seenAs = (response) => response.summaries[0].value;

test("a rule's subject lookup uses its own request's organisation and login when another organisation's request overlaps", async () => {
    const [a, b] = await overlap(summary, () => ({...individual, rule: subjectLookupRule}));

    expect(a.status).toBe("success");
    expect(seenAs(a)).toBe("ORG-A|tok-A");
    expect(seenAs(b)).toBe("ORG-B|tok-B");
});

test("old-style uploaded rules are fetched, run and cached for the request's own organisation when requests overlap", async () => {
    const decisionBody = () => ({
        ...individual,
        rule: {workFlowType: "Individual", formUuid: FORM_UUID, decisionCode: "", visitScheduleCode: "", checklistCode: ""},
        visitSchedules: []
    });

    const [a, b] = await overlap(rulesController, decisionBody);

    expect(a.decisions.encounterDecisions).toEqual([{name: "Organisation", value: "ORG-A"}]);
    expect(b.decisions.encounterDecisions).toEqual([{name: "Organisation", value: "ORG-B"}]);
    calls.filter(c => c.url.includes("/rule")).forEach(c => expect(["ORG-A|tok-A", "ORG-B|tok-B"]).toContain(`${c.org}|${c.token}`));

    const cachedFor = (org) => cache[org].OrgDecision.exec({}, {}).encounterDecisions[0].value;
    expect(Object.keys(cache).sort()).toEqual(["ORG-A", "ORG-B"]);
    expect(cachedFor("ORG-A")).toBe("ORG-A");
    expect(cachedFor("ORG-B")).toBe("ORG-B");

    // A later request for A is served from A's own cached bundle.
    const again = await run(rulesController, ORG_A, decisionBody());
    expect(again.decisions.encounterDecisions).toEqual([{name: "Organisation", value: "ORG-A"}]);
});

test("a request without an organisation header does not inherit the previous request's organisation or login", async () => {
    await run(summary, ORG_A, {...individual, rule: subjectLookupRule});
    calls = [];

    const response = await run(summary, {}, {...individual, rule: subjectLookupRule});

    expect(seenAs(response)).toBe("undefined|undefined");
    expect(calls.filter(c => c.url.includes("/web/individual/"))).toEqual([
        expect.objectContaining({org: undefined, token: undefined, user: undefined})
    ]);
});

test("a bundle fetched without an organisation is not cached", async () => {
    await run(rulesController, {"auth-token": "tok-X"}, {
        ...individual,
        rule: {workFlowType: "Individual", formUuid: FORM_UUID, decisionCode: "", visitScheduleCode: "", checklistCode: ""},
        visitSchedules: []
    });

    expect(Object.keys(cache)).toEqual([]);
});

test("cleaning the rules cache without an organisation clears nothing and says so", async () => {
    cache["ORG-A"] = {};
    const {res, next} = getMockRes({});

    await cleanRulesCache(request({}, {}), res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(Object.keys(cache)).toEqual(["ORG-A"]);
});

test("cleaning the rules cache clears only the calling organisation's bundle", async () => {
    // The last request before the clean is B's, so a clean that used shared state would hit B.
    await run(summary, ORG_B, {...individual, rule: subjectLookupRule});
    cache["ORG-A"] = {};
    cache["ORG-B"] = {};
    const {res, next} = getMockRes({});

    await cleanRulesCache(request(ORG_A, {}), res, next);

    expect(Object.keys(cache)).toEqual(["ORG-B"]);
});

test("no login is written to the log", async () => {
    const logged = captureLogs();

    await overlap(summary, () => ({...individual, rule: subjectLookupRule}));

    expect(logged.length).toBeGreaterThan(0);
    logged.forEach(line => {
        expect(line).not.toContain("tok-A");
        expect(line).not.toContain("tok-B");
    });
});

test("no login is written to the log when a rule's call to avni-server is refused", async () => {
    const logged = captureLogs();
    const refusedLookupRule = {
        workFlowType: "SubjectSummary",
        subjectSummaryCode: "({params}) => params.services.individualService.getSubjectByUUID('refused')"
    };

    const response = await run(summary, ORG_A, {...individual, rule: refusedLookupRule});

    expect(response.status).toBe("failure");
    expect(response.error.message).toBe("Request failed with status code 401");
    expect(logged.some(line => line.includes("Request failed with status code 401"))).toBe(true);
    logged.forEach(line => expect(line).not.toContain("tok-A"));
});

test("no login is written to the log when an upload's call to avni-server is refused", async () => {
    const logged = captureLogs();
    jest.spyOn(observationBuilder, "BuildObservations").mockImplementation(async () => {
        const config = {url: "/upload/media", headers: {"AUTH-TOKEN": "tok-A", "ORGANISATION-UUID": "ORG-A"}};
        throw axiosError("Request failed with status code 401", config, 401);
    });

    const response = await run(buildObservationAndRunRules, ORG_A, {});

    expect(response.errors[0]).toContain("Request failed with status code 401");
    expect(logged.some(line => line.includes("Request failed with status code 401"))).toBe(true);
    logged.forEach(line => expect(line).not.toContain("tok-A"));
});

test("an unhandled rejection is logged by its stack, without the login its request carried", () => {
    const logged = captureLogs();
    const refused = axiosError("Request failed with status code 401",
        {url: "/web/individual/x", headers: {"AUTH-TOKEN": "tok-A", "ORGANISATION-UUID": "ORG-A"}}, 401);

    logUnhandledRejection(refused);

    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("Request failed with status code 401");
    expect(logged[0]).not.toContain("tok-A");
});

test("an eligibility rule that throws an error carrying a login is logged without the login", async () => {
    const logged = captureLogs();
    const throwsRefusedCall = "({params}) => { throw Object.assign(new Error('Request failed with status code 401')," +
        " {config: {headers: {'AUTH-TOKEN': 'tok-A'}}}); }";

    const response = await run(encounterEligibility, ORG_A, {
        individual, ruleEntityType: "Program",
        entityTypes: [{uuid: "p1", name: "p1", voided: false, active: true, entityEligibilityCheckRule: throwsRefusedCall}]
    });

    expect(response.eligibilityRuleEntities[0]).toMatchObject({isEligible: true, typeUUID: "p1"});
    expect(logged.some(line => line.includes("Request failed with status code 401") && line.includes("p1"))).toBe(true);
    logged.forEach(line => expect(line).not.toContain("tok-A"));
});

test("app.js registers the unhandled-rejection handler before it serves", () => {
    const stubbed = ["@babel/register", "@babel/polyfill", "express"];
    try {
    jest.isolateModules(() => {
        const order = [];
        const listen = jest.fn(() => order.push("listen"));
        jest.doMock("@babel/register", () => jest.fn());
        jest.doMock("@babel/polyfill", () => ({}));
        jest.doMock("express", () => {
            const express = () => ({use: jest.fn(), listen});
            express.Router = () => ({get: jest.fn(), post: jest.fn()});
            return express;
        });
        const added = [];
        jest.spyOn(process, "on").mockImplementation((event, handler) => {
            added.push({event, handler});
            order.push(event);
            return process;
        });

        require("../../app");

        expect(order.indexOf("unhandledRejection")).toBeGreaterThanOrEqual(0);
        expect(order.indexOf("unhandledRejection")).toBeLessThan(order.indexOf("listen"));
        const handler = added.find(h => h.event === "unhandledRejection");
        expect(handler).toBeDefined();
        const logged = captureLogs();
        handler.handler(axiosError("Request failed with status code 401", {headers: {"AUTH-TOKEN": "tok-A"}}, 401));
        expect(logged).toEqual([expect.stringContaining("Request failed with status code 401")]);
        expect(logged[0]).not.toContain("tok-A");
    });
    } finally {
        stubbed.forEach(name => jest.dontMock(name));
    }
});

test.each([
    ["a message that is an object", {message: {headers: {"AUTH-TOKEN": "tok-A"}}}],
    ["a stack that is an object", {stack: {config: {headers: {"AUTH-TOKEN": "tok-A"}}}}],
    ["an Error whose message was replaced by an object", Object.assign(new Error("x"), {stack: undefined, message: {"AUTH-TOKEN": "tok-A"}})],
])("loggable gives text, never the object, for %s", (name, thrown) => {
    const text = loggable(thrown);

    expect(typeof text).toBe("string");
    expect(text).not.toContain("tok-A");
});
