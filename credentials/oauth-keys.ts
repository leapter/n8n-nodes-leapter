import type { ICredentialDataDecryptedObject, IDataObject } from 'n8n-workflow';
import { clusterBaseUrl } from './eval-keys';
import type { EvalKeyMap } from './eval-keys';

export interface OAuthKeyState {
	latest: EvalKeyMap;
	unsaved: boolean;
	queue: Promise<unknown>;
	/** A refresh of this sign-in that is already running; joined instead of started again. */
	refresh?: Promise<IDataObject>;
}

const states = new Map<string, OAuthKeyState>();

export function tokenData(credentials: ICredentialDataDecryptedObject): IDataObject {
	return (credentials.oauthTokenData ?? {}) as IDataObject;
}

/** Shared by provisioning and preAuthentication; never share keys between sign-ins or clusters. */
export function oauthKeyState(credentials: ICredentialDataDecryptedObject): OAuthKeyState {
	const signIn = signInIdOf(tokenData(credentials));
	const empty = (): OAuthKeyState => ({ latest: {}, unsaved: false, queue: Promise.resolve() });
	if (signIn === undefined) return empty();
	const id = `${clusterBaseUrl(credentials.clusterUrl)} ${signIn}`;
	let state = states.get(id);
	if (!state) {
		state = empty();
		states.set(id, state);
	}
	return state;
}

/** Stored keys plus keys created since n8n read this copy of the credential. */
export function oauthKeys(credentials: ICredentialDataDecryptedObject): EvalKeyMap {
	const cluster = clusterBaseUrl(credentials.clusterUrl);
	const stored = (tokenData(credentials).leapter_eval_keys ?? {}) as EvalKeyMap;
	const keys: EvalKeyMap = {};
	for (const map of [stored, oauthKeyState(credentials).latest]) {
		for (const [project, entry] of Object.entries(map)) {
			if (entry.cluster !== undefined && entry.cluster !== cluster) continue;
			if (!keys[project] || entry.mintedAt > keys[project].mintedAt) keys[project] = entry;
		}
	}
	return keys;
}

/** Claims of a JSON Web Token, or undefined when the value is not one. */
function claimsOf(value: unknown): { exp?: unknown; sub?: unknown } | undefined {
	if (typeof value !== 'string') return undefined;
	const parts = value.split('.');
	if (parts.length !== 3) return undefined;
	try {
		return JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as {
			exp?: unknown;
			sub?: unknown;
		};
	} catch {
		return undefined;
	}
}

/**
 * One sign-in, as the key of its state: the subject its tokens carry. A refresh replaces the
 * access token and may replace the id token, but never the subject. Without a readable subject
 * the tokens themselves name the sign-in, so the queue still serializes one person's requests.
 */
function signInIdOf(token: IDataObject): string | undefined {
	const tokens = [token.access_token, token.id_token].filter(
		(value): value is string => typeof value === 'string' && value !== '',
	);
	for (const value of tokens) {
		const { sub } = claimsOf(value) ?? {};
		if (typeof sub === 'string' && sub !== '') return sub;
	}
	return tokens.length > 0 ? tokens.join(' ') : undefined;
}

/**
 * Whether the access token can still be presented to the control plane. It is the token the
 * cluster takes: its audience is the cluster, and a cluster that runs its own sign-in service
 * puts the caller's groups in it. A minute is left for clock skew and the request itself. Only
 * an expiry this node can read may refuse a token; an opaque one is the cluster's to judge.
 */
export function accessTokenUsable(token: IDataObject): boolean {
	if (typeof token.access_token !== 'string' || token.access_token === '') return false;
	const { exp } = claimsOf(token.access_token) ?? {};
	if (typeof exp !== 'number' || !Number.isFinite(exp)) return true;
	return Date.now() / 1000 < exp - 60;
}
