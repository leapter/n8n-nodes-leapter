import type {
	ICredentialDataDecryptedObject,
	ICredentialType,
	IDataObject,
	IHttpRequestHelper,
	INodeProperties,
} from 'n8n-workflow';
import { DEFAULT_CLUSTER_URL } from './eval-keys';
import { oauthKeys, tokenData } from './oauth-keys';

// Every address derives from the Leapter Server: a cluster runs its own sign-in service at
// `<Leapter Server>/auth`, which answers on `/authorize` and `/token`. Advanced Settings override
// the run address, the sign-in server and each sign-in URL; turned off, the overrides do not count.
const tidy = (field: string) => `($self["${field}"] || "").trim().replace(/\\/+$/, "")`;
const advanced = (field: string) => `($self["showAdvanced"] === true ? ${tidy(field)} : "")`;
const server = `(${tidy('customClusterUrl')} || "${DEFAULT_CLUSTER_URL}")`;
const signInServer = `(${advanced('customSignInServer')} || ${server} + "/auth")`;
const signInUrl = (field: string, path: string) =>
	`={{ ${advanced(field)} || ${signInServer} + "${path}" }}`;

export class LeapterOAuth2Api implements ICredentialType {
	name = 'leapterOAuth2Api';
	extends = ['oAuth2Api'];
	displayName = 'Leapter OAuth2 API';
	documentationUrl = 'https://github.com/leapter/n8n-nodes-leapter#readme';
	icon = { light: 'file:leapter.svg', dark: 'file:leapter.dark.svg' } as const;

	properties: INodeProperties[] = [
		{
			displayName:
				"Create a Client ID for the OAuth Redirect URL above on your cluster's page Integration clients: the Leapter Server address plus /auth/clients/, for Leapter SaaS https://runtime.leapter.com/auth/clients/. Paste it below. A cluster without its own sign-in service answers that page with 404: use Service Account Key there.",
			name: 'registrationNotice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Leapter Server',
			name: 'customClusterUrl',
			type: 'string',
			default: DEFAULT_CLUSTER_URL,
			required: true,
			description:
				'The Leapter Runtime Cluster: the Admin UI address without /runtime-management/ui. Keep the default for Leapter SaaS.',
		},
		{
			displayName: 'Client ID',
			name: 'customClientId',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'int_…',
			description:
				"The Client ID of your integration client, from the cluster's page Integration clients",
		},
		{
			displayName: 'Advanced Settings',
			name: 'showAdvanced',
			type: 'boolean',
			default: false,
			description:
				'Whether to override the run address or the sign-in service. Turning this off clears the overrides when saved.',
		},
		{
			displayName: 'Run Address',
			name: 'customRunUrl',
			type: 'string',
			default: '',
			placeholder: 'Same as the Leapter Server',
			description: 'Where the cluster answers blueprint runs. Leave empty to use the Leapter Server.',
			displayOptions: { show: { showAdvanced: [true] } },
		},
		{
			displayName: 'Sign-in Server',
			name: 'customSignInServer',
			type: 'string',
			default: '',
			placeholder: 'Leapter Server + /auth',
			description:
				"The sign-in service of the cluster. Leave empty to use the cluster's own, at the Leapter Server plus /auth.",
			displayOptions: { show: { showAdvanced: [true] } },
		},
		{
			displayName: 'Authorization URL',
			name: 'customAuthUrl',
			type: 'string',
			default: '',
			placeholder: 'Sign-in Server + /authorize',
			description:
				'Where the sign-in starts. Leave empty to use the Sign-in Server plus /authorize. A sign-in server publishes it in .well-known/openid-configuration as authorization_endpoint.',
			displayOptions: { show: { showAdvanced: [true] } },
		},
		{
			displayName: 'Access Token URL',
			name: 'customAccessTokenUrl',
			type: 'string',
			default: '',
			placeholder: 'Sign-in Server + /token',
			description:
				'Where n8n exchanges the sign-in code for tokens. Leave empty to use the Sign-in Server plus /token. A sign-in server publishes it in .well-known/openid-configuration as token_endpoint.',
			displayOptions: { show: { showAdvanced: [true] } },
		},
		{ displayName: 'Grant Type', name: 'grantType', type: 'hidden', default: 'pkce' },
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: signInUrl('customAuthUrl', '/authorize'),
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: signInUrl('customAccessTokenUrl', '/token'),
		},
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'hidden',
			default: '={{ ($self["customClientId"] || "").trim() }}',
		},
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'hidden',
			typeOptions: { password: true },
			default: '',
		},
		{ displayName: 'Scope', name: 'scope', type: 'hidden', default: 'openid email profile' },
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: '',
		},
		{ displayName: 'Authentication', name: 'authentication', type: 'hidden', default: 'header' },
		{
			displayName: 'Leapter Server',
			name: 'clusterUrl',
			type: 'hidden',
			default: `={{ ${server} }}`,
		},
		{
			displayName: 'Run Address',
			name: 'runUrl',
			type: 'hidden',
			default: `={{ ${advanced('customRunUrl')} }}`,
		},
	];

	// n8n >= 2.27 merges this into oauthTokenData during refresh and stores it encrypted.
	// Provisioning creates the keys; this hook only carries them through refresh and reconnect.
	async preAuthentication(
		this: IHttpRequestHelper,
		credentials: ICredentialDataDecryptedObject,
	): Promise<IDataObject> {
		return {
			oauthTokenData: { ...tokenData(credentials), leapter_eval_keys: oauthKeys(credentials) },
		};
	}
}
