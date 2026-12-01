import type {
	ICredentialDataDecryptedObject,
	ICredentialType,
	IDataObject,
	IHttpRequestHelper,
	INodeProperties,
} from 'n8n-workflow';
import { DEFAULT_CLUSTER_URL } from './eval-keys';
import { oauthKeys, tokenData } from './oauth-keys';

// Public sign-in defaults for hosted Leapter and its shared n8n OAuth client.
const SIGN_IN_SERVER = 'https://yyahhgbxjvmqtdbgqgiy.supabase.co/auth/v1';
const CLIENT_ID = 'e97ead56-420a-4298-8784-ff4775034c7c';
const connectionValue = (production: string, custom: string) =>
	`={{ $self["showAdvanced"] === true ? ${custom} : "${production}" }}`;
const signInServer = '($self["customSignInServer"] || "").trim().replace(/\\/+$/, "")';

export class LeapterOAuth2Api implements ICredentialType {
	name = 'leapterOAuth2Api';
	extends = ['oAuth2Api'];
	displayName = 'Leapter OAuth2 API';
	documentationUrl = 'https://github.com/leapter/n8n-nodes-leapter#readme';
	icon = { light: 'file:leapter.svg', dark: 'file:leapter.dark.svg' } as const;

	properties: INodeProperties[] = [
		{
			displayName:
				'Ask an owner or admin of your Leapter team to create a Client ID with the OAuth Redirect URL above in the Leapter Lab (Integrations → OAuth Clients), then enter that Client ID. For self-hosted Leapter, ask your administrator. Alternatively, use Service Account Key.',
			name: 'registrationNotice',
			type: 'notice',
			default: '',
		},
		{
			// Named for compatibility: it was a custom setting before every n8n instance had its own client.
			// Empty for a new credential: the shared client knows only the callbacks Leapter registered
			// by hand, so pre-filling it would end in a redirect error on other n8n instances.
			displayName: 'Client ID',
			name: 'customClientId',
			type: 'string',
			default: '',
			placeholder: 'Client ID from the Leapter Lab',
			required: true,
			description: 'The Client ID your team created for this n8n instance in the Leapter Lab',
		},
		{
			displayName: 'Advanced Settings',
			name: 'showAdvanced',
			type: 'boolean',
			default: false,
			description:
				'Whether to configure server and sign-in settings for another Leapter installation. Turning this off resets them, but not the Client ID, to hosted Leapter when saved.',
		},
		{
			displayName: 'Leapter Server',
			name: 'customClusterUrl',
			type: 'string',
			default: DEFAULT_CLUSTER_URL,
			required: true,
			description: 'The Leapter Runtime Cluster. Only change for self-hosted clusters or development.',
			displayOptions: { show: { showAdvanced: [true] } },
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
			default: SIGN_IN_SERVER,
			required: true,
			description: 'The identity provider used to sign in to this cluster',
			hint: "Ask your Leapter administrator for the Sign-in Server and the Client ID of the cluster's n8n sign-in client.",
			displayOptions: { show: { showAdvanced: [true] } },
		},
		{ displayName: 'Grant Type', name: 'grantType', type: 'hidden', default: 'pkce' },
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: connectionValue(
				`${SIGN_IN_SERVER}/oauth/authorize`,
				`${signInServer} + "/oauth/authorize"`,
			),
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: connectionValue(`${SIGN_IN_SERVER}/oauth/token`, `${signInServer} + "/oauth/token"`),
		},
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'hidden',
			// Credentials saved before Client ID was shown outside Advanced Settings, or saved with the
			// shared client while that was the default, may not have it: they keep the shared client
			default: `={{ ($self["customClientId"] || "${CLIENT_ID}").trim() }}`,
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
			default: connectionValue(DEFAULT_CLUSTER_URL, '$self["customClusterUrl"]'),
		},
		{
			displayName: 'Run Address',
			name: 'runUrl',
			type: 'hidden',
			default: connectionValue('', '$self["customRunUrl"] || ""'),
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
