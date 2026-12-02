/// <reference types="vite/client" />

interface ImportMetaEnv {
    /** The agent's public key, `pk_...`, from its install page in Ronza Chat. */
    readonly VITE_RONZA_AGENT_KEY: string;
    /** Your server's route that answers an identity token for the signed-in user. Default `/api/ronza-token`. */
    readonly VITE_RONZA_TOKEN_URL?: string;
    /** Where the chat's script comes from. Left out: https://cdn.ronza.ai. */
    readonly VITE_RONZA_SCRIPT_ORIGIN?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
