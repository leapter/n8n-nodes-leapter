# n8n-nodes-leapter

This is an n8n community node that lets you use [Leapter](https://leapter.com) in your n8n workflows.

Leapter is a decision logic platform: business rules live as visual, versioned **Blueprints**. You describe a rule in plain language and Leapter's AI agents draft the Blueprint for you — then humans review and approve it. At runtime, the approved Blueprint executes deterministically: the same input always produces the same output, with no LLM anywhere in the execution path. This node lists the public Blueprints deployed to your Leapter Runtime Cluster and runs them from your workflow, either as a regular node or as a tool on an AI Agent.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation platform.

## Table of Contents

- [New to Leapter?](#new-to-leapter)
- [Why Use This Node](#why-use-this-node)
- [Installation](#installation)
- [Development Setup](#development-setup)
- [Operations](#operations)
- [Credentials](#credentials)
- [Compatibility](#compatibility)
- [Usage](#usage)
- [Resources](#resources)
- [Version history](#version-history)

## New to Leapter?

You need a Leapter account and one deployed project before the node has anything to run.

1. **Create an account** at [lab.leapter.com](https://lab.leapter.com).
2. **Create a project.** Describe your rule in plain language, or start with a ready-made example such as the Pizza Pricing Calculator.
3. **Deploy it.** Click **Deploy** in the project's toolbar, then **Create release**, and deploy to `playground`. See the [step-by-step guide](https://docs.leapter.com/rc/user-guide/deploy-and-call).
4. **Connect the node** with [OAuth2 Sign-in](#oauth2-sign-in), then pick your project and Blueprint.

## Why Use This Node

The Leapter node is the easiest, most reliable way to run Leapter Blueprints from n8n, without wiring up REST URLs, evaluation keys, or JSON schemas by hand:

- **Automatic evaluation keys**: Sign in once with OAuth2 (or a Service Account Key on a customer-hosted cluster). The node creates and stores each project's evaluation key on first use, waits for new keys or deploys to become active, and, with a Service Account Key, replaces a revoked evaluation key automatically.
- **Discovery and visual field mapping**: Pick projects and public Blueprints from lists instead of copying run URLs and IDs. Input fields, types, descriptions, required flags, and enums come straight from each Blueprint's OpenAPI specification, and storing the Blueprint's ID keeps workflows working when a Blueprint is renamed.
- **AI Agent tool support**: Attach the node to an n8n AI Agent as a tool. Project and Blueprint stay fixed in the node configuration while the model fills typed inputs via `$fromAI(...)`. To let an agent choose across all Blueprints of an application instead, connect Leapter's [MCP endpoint](https://docs.leapter.com/rc/user-guide/connect-mcp).
- **Traceability and readable errors**: Each run sends n8n's execution ID as `X-Correlation-Id` (searchable under **Runs** in the Admin UI), returns `_metadata.runId` with the output, and turns validation errors, rate limits, and Blueprint exceptions into clear messages.

## Installation

### n8n Cloud

The node is verified by n8n. Open the node panel in the editor, search for **Leapter** and add it to your workflow. If it does not show up, enable verified community nodes in the n8n Admin Panel and restart your instance.

### Self-hosted n8n

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation, using the package name `n8n-nodes-leapter`.

> **Renamed in v0.1.4.** This package was previously released as `@leapter/n8n-nodes-leapter`,
> which is now deprecated. Existing installations keep working but do not update automatically —
> reinstall using the new name to receive further releases.

## Development Setup

### Prerequisites

- **Node.js**: Use a version supported by your n8n release: n8n 2.27.5 requires Node 22.22 or later; n8n 2.44.7 requires Node 24 or later.
- **pnpm**: Package manager

To check your Node.js version:
```bash
node -v
```

If you need to switch versions using Homebrew:
```bash
brew install node@24
brew unlink node
brew link --overwrite node@24
```

### Install Dependencies

```bash
pnpm install
```

### Scripts

| Script | Description |
|--------|-------------|
| `pnpm dev` | Start n8n with the node in development mode (with hot reload) |
| `pnpm build` | Build the node for production |
| `pnpm build:watch` | Build and watch for changes |
| `pnpm lint` | Run ESLint |
| `pnpm lint:fix` | Fix linting issues |

Releases are cut from the GitHub Releases UI: draft a release with a `vX.Y.Z` tag and publish it. The version is taken from the tag (see `.github/workflows/publish.yml`); the `version` field in `package.json` is a placeholder.

### Running Locally

1. Install dependencies:
   ```bash
   pnpm install
   ```

2. Start the development server:
   ```bash
   pnpm dev
   ```

3. Open n8n in your browser:
   ```
   http://localhost:5678
   ```

The Leapter node will be available in the n8n node picker.

## Operations

The Leapter node provides dynamic operations based on the Blueprints deployed to your Runtime Cluster:

- **Execute Blueprint**: Run any public Leapter Blueprint with input parameters
- **Dynamic Discovery**: Lists the projects and Blueprints your credential reaches and reads each Blueprint's input fields from its OpenAPI specification

### How It Works

1. Select a **Project**: opening the field lists every deployed project with public Blueprints that your credential reaches. When the credential reaches more than one environment, each project is shown as `environment · project`.
2. Select a **Blueprint**: the dropdown lists the project's public Blueprints
3. Configure input parameters using either:
   - **Visual Mode**: Map fields visually with type hints
   - **JSON Mode**: Provide raw JSON input for advanced use cases
4. Execute and receive results with the run ID

The first use of a project creates its access key automatically; the node starts this as soon as you choose the project. The key takes up to a minute to become active. Once you have chosen the blueprint, a yellow note says "On first use, Leapter activates access to this project. This can take up to a minute; the fields load automatically.", n8n shows "Fetching parameters", and the node asks again every 10 s, up to 6 times. The fields then appear by themselves and the note disappears; you do not need to click anything. Only if the key is still not active after a minute does the list say "Access to <project> is still not active after a minute. Click Retry to try again." A first run waits the same way and then notes in its output: "Access to <project> was activated; this run waited <n> s." Later runs start at once. A Blueprint without inputs shows "This blueprint takes no inputs. Run it as it is." and runs with an empty input.

## Credentials

Choose **Service Account Key** or **OAuth2** in the selector at the top right of the node's credential section.

- **Service Account Key** is the default, for shared or unattended workflows. An admin gives you a key of the cluster's `n8n` service account. Existing workflows keep using this credential without changes.
- **OAuth2** signs in with your own Leapter account, for members on a registered n8n install. You need the **operator** role in the target environment and n8n **2.27 or later**. On Leapter SaaS, every registered user has this role in the `playground` environment.

Both credentials create and store a project's evaluation key on first use. Runs send only that key to the engine; management calls use the service key or the signed-in member's access token.

### Service Account Key

**For enterprise customers with their own Runtime Cluster only.** The Leapter SaaS cluster (`runtime.leapter.com`) has no service account for n8n. There, use the **OAuth2 Sign-in** credential below and sign in as yourself. A customer-hosted cluster can create a service account and a key for n8n; ask your cluster admin.

1. **Deploy the project** in the Leapter Lab to an environment of your Runtime Cluster.
2. **Create a key for the `n8n` service account** in the Runtime Cluster's Admin UI: **Service accounts → n8n → Create key**. Copy the key (starts with `lk_mgmt_`).
3. **Create the credential** in n8n: add a "Leapter API" credential, paste that key and save; n8n tests it. For a self-hosted or development cluster, turn on **Advanced Settings** and enter its address as **Leapter Server**, and **Run Address** when it answers runs on another address.

#### Service Account Key Fields

| Field | Description | Required |
|-------|-------------|----------|
| Service Key | A key of the `n8n` service account (starts with `lk_mgmt_`) | Yes |
| Advanced Settings | Shows the address fields | No |
| Leapter Server | The Leapter Runtime Cluster: the Admin UI's address without `/runtime-management/ui`. Default `https://runtime.leapter.com`; only change for self-hosted clusters or development | No |
| Run Address | Where the cluster answers blueprint runs. Empty means the Leapter Server; a local cluster answers them on `http://localhost:3003` | No |

### OAuth2 Sign-in

This is the way to connect on the Leapter SaaS cluster and on a customer cluster with its own sign-in service.

1. Select **OAuth2** in the Leapter node and create a **Leapter OAuth2 API** credential. Copy its **OAuth Redirect URL**.
2. Open your cluster's page **Integration clients** at `<Leapter Server>/auth/clients/` (Leapter SaaS: `https://runtime.leapter.com/auth/clients/`), sign in, add a client with that redirect URL, and copy its **Client ID**.
3. Paste the **Client ID**. On Leapter SaaS, keep the default **Leapter Server**; for another cluster, enter its address.
4. Click **Connect**, sign in, and allow access. Then pick a project and Blueprint in the node.

The redirect URL must match exactly. On n8n Cloud it is `https://oauth.n8n.cloud/oauth2/callback`; a self-hosted n8n has its own, so always copy the one shown in the credential. If the sign-in stops with `invalid_redirect_uri`, the client was registered with a different URL: add a new client with the URL from the credential and use its Client ID.

| Field | Value | Required |
|-------|-------|----------|
| Leapter Server | Your Runtime Cluster's address. Default `https://runtime.leapter.com` (Leapter SaaS) | Yes |
| Client ID | From the page **Integration clients** | Yes |
| Advanced Settings | Shows the override fields below | No |
| Run Address | Where the cluster answers runs; leave empty to use the Leapter Server | No |
| Sign-in Server | Leave empty for the cluster's own sign-in service, `<Leapter Server>/auth` | No |
| Authorization URL | Leave empty for `<sign-in server>/authorize` | No |
| Access Token URL | Leave empty for `<sign-in server>/token` | No |

The sign-in server publishes both URLs at `<sign-in server>/.well-known/openid-configuration`, as `authorization_endpoint` and `token_endpoint`. Fill the override fields only for a sign-in server that answers elsewhere. A cluster without its own sign-in service answers `<Leapter Server>/auth/clients/` with `404`; use the Service Account Key there.

The sign-in uses OAuth2 with PKCE and the `openid email profile` scopes. Management calls send your access token: its audience is the cluster, and a cluster with its own sign-in service puts your group memberships in it. A spent access token is refreshed before the call, so lists keep working during a long editor session; some clusters issue tokens that last only ten minutes. When the refresh fails, listing projects or Blueprints and granting access to another project needs **Reconnect** (called **Switch account** in some n8n versions). Runs for projects with stored evaluation keys keep working, including after an n8n restart. Reconnecting preserves those keys.

**Disconnect** is different from expiry or reconnect: n8n deletes the credential's OAuth token data, including its saved evaluation keys for **all projects using that credential**. Runs then require a new connection and new keys, which may need up to a minute to activate. Disconnect does not revoke the old evaluation keys on the cluster; revoke those separately in the Admin UI when they are no longer needed.

n8n stores evaluation keys encrypted in the credential and does not send them to the editor. For OAuth2 they live inside the stored token data alongside the access, refresh and id tokens. Anyone able to export decrypted credentials can read the keys.

## Compatibility

- **Minimum n8n version**: 2.0.0 for Service Account Key; 2.27.0 for OAuth2 sign-in
- **CI type-check & unit tests**: `n8n-workflow` 2.0.1 (shipped with n8n 2.0.3) and the newest lockfile version
- **OAuth2 tested with**: n8n 2.27.5 and 2.44.7, including reconnect, expired sign-in and persisted-key runs
- **Service Account Key tested with**: n8n 2.0.3, 2.27.5, 2.39.6, 2.44.5 and 2.44.7

## Usage

### Visual Mode (Recommended)

Visual mode provides a guided experience with field-by-field mapping:

1. Select your project and Blueprint
2. The node automatically loads available input fields
3. Map values from previous nodes or enter static values
4. Each field shows its type and whether it's required

### JSON Mode

For advanced users or complex payloads:

1. Select your project and Blueprint
2. Switch **Input Mode** to "JSON"
3. Enter your parameters as a JSON object
4. Refer to the OpenAPI spec for field definitions

### As a tool of an AI Agent

Connect the Leapter node to an AI Agent's **Tool** input, choose project and blueprint, and describe the tool in **Description**. The model can supply the inputs:

- **Visual Mapping**: let the model define each field (the ✨ button, or `{{ $fromAI('claimAmount', 'Claim amount', 'number') }}`).
- **JSON**: `{{ $fromAI('claim', 'The claim as a JSON object: {...}', 'json') }}`; the node takes the object as it is.

The run's result, including `_metadata.runId`, goes back to the agent.

### Example Workflow

```
Trigger → Leapter (Execute Blueprint) → Process Results
```

### Output

The node returns:
- **Response data**: The Blueprint execution results (`outputData`)
- **Metadata**:
  - `runId`: Unique identifier for the run

Runs appear in the Admin UI under **Runs**, with the n8n execution ID as their correlation ID.

### Error Handling

| Answer | Message |
|--------|---------|
| 403 from the cluster | "The cluster refused the service key. It was revoked or has no rights here. Create a new key in the Admin UI: Service accounts → n8n → Create key." |
| 401 from a run, after the node's own retries (6, 10 s apart) | "The project's access key is not active yet or was revoked. Try again in a minute." |
| 404 without a JSON body, after the node's own retries (6, 10 s apart) | "The cluster serves nothing at this address yet. A newly deployed project takes about a minute to be reachable." |
| 400 | The cluster's `detail`, then one line per invalid field: `<field>: <message>` |
| 500 | The cluster's `detail`, plus the Blueprint's exception type |
| 429 or 503 | The cluster's `detail`, plus "Retry after <n> s" when the cluster says so. Use n8n's **Retry On Fail** setting to retry automatically. |
| Any other | The cluster's `detail`, else its `title`, else "Request failed with status <n>" |

While loading the field list, a 401 or 404 is retried the same way; only if it persists does the list show "Access to <project> is still not active after a minute. Click Retry to try again."

With **Continue On Fail**, a failed item outputs `{ error, statusCode, ...body }`.

- **Timeout errors**: Increase the timeout in node options (default: 30 seconds)

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/community-nodes/)
- [Leapter Documentation](https://docs.leapter.com)
- [Leapter n8n Integration Guide](https://github.com/leapter/n8n-nodes-leapter#readme)

## Version history

See [GitHub Releases](https://github.com/leapter/n8n-nodes-leapter/releases) for full release notes.

### 0.3.0

- **Breaking for OAuth2:** The sign-in goes through the Runtime Cluster's own sign-in service. The credential needs a **Client ID** from the cluster's **Integration clients** page; an OAuth2 credential created with 0.2.0 needs that Client ID and a reconnect. Runs with stored evaluation keys keep working in the meantime. Service Account Key credentials do not change.
- A spent sign-in is refreshed automatically, so the project, Blueprint and field lists keep loading in a long editor session
- **Map Automatically** sends the fields of the incoming item that the Blueprint names as inputs
- Field mapping: list inputs are `array` fields, number choices are dropdowns, and a list of choices shows its allowed values
- Evaluation keys the node creates are named `n8n: <credential name>`

### 0.2.0

- **Breaking:** Switched to the Leapter Runtime Cluster. Workflows built with 0.1.x must be configured with a new credential.
- Added **Service Account Key** authentication (for customer-hosted clusters) and **OAuth2** sign-in (n8n 2.27 or later)
- Automatic per-project evaluation key creation and activation retries on first use
- Multi-environment project discovery and AI Agent tool support (`usableAsTool`)

### 0.1.4

- Renamed package from `@leapter/n8n-nodes-leapter` to `n8n-nodes-leapter`

### 0.1.0

- Initial release
- Dynamic project and Blueprint discovery
- Visual and JSON input modes
- Resource mapper for visual field mapping
- Execution metadata with run ID and editor links
