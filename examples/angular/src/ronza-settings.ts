/**
 * Set at build time by `define` in angular.json, or on the command line:
 *   ng build --define "RONZA_AGENT_KEY='pk_...'" --define "RONZA_TOKEN_URL='/api/ronza-token'"
 * (the Angular CLI's way to put a build-time value into the code). Only public values: they end up in the page.
 */
declare const RONZA_AGENT_KEY: string;
declare const RONZA_TOKEN_URL: string;
declare const RONZA_SCRIPT_ORIGIN: string | undefined;

export const ronzaSettings = {
    /** The agent's public key, `pk_...`, from its install page in Ronza Chat. */
    agentKey: RONZA_AGENT_KEY,
    /** Your server's route that answers an identity token for the signed-in user (see recipes/). */
    tokenUrl: RONZA_TOKEN_URL,
    /** Where the chat's script comes from. Left undefined: https://cdn.ronza.ai. */
    scriptOrigin: RONZA_SCRIPT_ORIGIN,
};
