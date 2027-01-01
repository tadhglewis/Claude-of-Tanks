/**
 * `?server-file` plays online battles on a server of Devs Listened, where no player is the host: matchServer.js.
 * Only for trying it out, and nothing links to it.
 */
export const ON_SERVER = new URLSearchParams(globalThis.location?.search).has('server-file');
