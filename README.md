# Relayplane

Use the Relayplane console to connect model providers and test inference from a local workspace. The overview labels sample request and spend metrics. Use Activity to view connection events and prompt results for the current tab.

## Run locally

From the repository root, start the console with Python 3.10 or later.

```sh
python3 server.py
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Set the `PORT` environment variable to use another port.

## Connect a provider

Select **Providers**, select **Connect**, and enter the credential and model details.

| Provider | Credential | Model details |
| --- | --- | --- |
| Azure OpenAI | Azure OpenAI API key | Resource name and deployment name |
| Amazon Bedrock | Bedrock API key | AWS Region and Converse-compatible model or inference profile ID |
| Google Vertex AI | Google OAuth access token | Google Cloud project ID, Vertex AI location, and Gemini model ID |
| Anthropic | Anthropic API key | Claude model ID |
| OpenAI | OpenAI API key | OpenAI model ID |

Select **Test & connect**, then use **Playground** to run a prompt. The Bedrock and Vertex AI connection tests send a short prompt and may incur charges. The other connection tests verify API access. A Playground request verifies access to the configured model.

The console listens on loopback for local use. Credentials stay in server memory and become unusable after one hour of session inactivity or on server restart. Select **Disconnect** to remove a credential.
