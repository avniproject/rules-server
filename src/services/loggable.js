import {get} from "lodash";

// An axios error carries the request it failed on, headers and AUTH-TOKEN included, so only its stack
// (or message) is ever logged, never the error object (avniproject/rules-server#44).
// Logging must never throw: a rule can throw a value that cannot be turned into text.
// Only text is returned: a stack or message that is an object would be printed in full by the logger.
export const loggable = (err) => {
    try {
        const text = [get(err, 'stack'), get(err, 'message')].find(t => typeof t === "string" && t !== "");
        return text || String(err);
    } catch (e) {
        return "Error that cannot be converted to text";
    }
};

// A rule that calls avni-server without awaiting leaves a rejection no controller catches. Newer Node
// prints such a rejection with all its properties (the login included) and stops the process; log the
// stack only and keep serving.
export const logUnhandledRejection = (reason) => console.error("Unhandled rejection", loggable(reason));
