# Hosting on Azure Functions (Flex Consumption)

Supabase remains the database, authentication provider, and file store. Azure hosts the ADUF web server as a Node.js 22 Azure Function App on **Flex Consumption**. This replaces the previous Azure Container Apps + Azure Container Registry path with a code package; Docker and ACR are not part of this deployment.

The app is wrapped by one catch-all HTTP-triggered Function, so page rendering, server functions, webhooks, and `/api/*` routes stay on the same origin. Nitro's Cloudflare-compatible Fetch output is invoked by the Azure Node.js Functions v4 worker, and the adapter serves the generated public assets from the same package.

## Cost behavior

Flex Consumption defaults to **zero always-ready instances** and scales HTTP work from zero. There is no idle container replica or registry image to keep paying for. That does not guarantee a $0 Azure bill: the Function App needs a general-purpose storage account, and storage transactions, monitoring/log ingestion, networking, and executions can incur charges. Azure's published Flex Consumption free grant is 250,000 executions and 100,000 GB-seconds per month on qualifying paid Consumption subscriptions; do not assume the grant applies to an Azure for Students subscription. Check Cost Management and set a budget alert.

The runbook caps the app at three on-demand instances as a conservative starting point. You can lower that cap for credit protection or raise it after testing. A zero always-ready count means cold starts are expected.

## Create the Function App once

Use Azure Cloud Shell or a machine with a current Azure CLI. Choose a region supported by Flex Consumption and keep the Function App and its Storage account in that region. These commands create resources but do not remove the existing Container App or registry.

```bash
az login
az account show --output table
az functionapp list-flexconsumption-locations --query "sort_by(@, &name)[].name" -o table

RESOURCE_GROUP="<your-resource-group>"
LOCATION="<supported-region>"
STORAGE_NAME="<globally-unique-lowercase-storage-name>"
FUNCTION_APP="<globally-unique-function-app-name>"

# Reuse your existing resource group if appropriate; otherwise create one.
az group create --name "$RESOURCE_GROUP" --location "$LOCATION"
az storage account create \
  --name "$STORAGE_NAME" \
  --location "$LOCATION" \
  --resource-group "$RESOURCE_GROUP" \
  --sku Standard_LRS \
  --allow-blob-public-access false

az functionapp create \
  --resource-group "$RESOURCE_GROUP" \
  --name "$FUNCTION_APP" \
  --storage-account "$STORAGE_NAME" \
  --flexconsumption-location "$LOCATION" \
  --runtime node \
  --runtime-version 22 \
  --instance-memory 2048

# Keep on-demand scale bounded while still allowing scale-to-zero.
az functionapp scale config set \
  --resource-group "$RESOURCE_GROUP" \
  --name "$FUNCTION_APP" \
  --maximum-instance-count 3

# Verify zero always-ready instances. If an HTTP always-ready setting exists, remove it.
az functionapp scale config show --resource-group "$RESOURCE_GROUP" --name "$FUNCTION_APP" -o json
# Only if the show output lists an HTTP always-ready setting:
# az functionapp scale config always-ready delete --resource-group "$RESOURCE_GROUP" --name "$FUNCTION_APP" --setting-names http
```

Do not enable a Premium/Dedicated plan, add an always-ready instance, or use the Flex container-image option if the goal is to keep idle compute at zero and avoid ACR.

## Configure app settings and GitHub

1. In the Function App's **Settings → Environment variables**, copy the server-side values from your existing Container App. At minimum configure `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TOKEN_ENCRYPTION_KEY`, `APP_URL` (the new `https://<function-app>.azurewebsites.net` origin), and `CRON_SECRET`. Keep provider, payment, Composio, email, error reporting, and Redis secrets only if you use them. Do not add `VITE_` browser values as server secrets; those are build-time settings.
2. Set `PURGE_TIMER=off`. The Functions worker can be recycled or scaled to zero, so a process-local interval is not a reliable scheduler; GitHub Actions already invokes the protected hourly and daily cleanup endpoints.
3. In GitHub **Settings → Secrets and variables → Actions**, retain `AZURE_CREDENTIALS` (the service principal must have deployment rights on the Function App's resource group). Set repository variables `AZURE_FUNCTION_APP` and `AZURE_RESOURCE_GROUP`. Keep `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` secrets, plus optional `VITE_SENTRY_DSN`, `VITE_DD_APPLICATION_ID`, and `VITE_DD_CLIENT_TOKEN`; `VITE_DD_SITE` remains an optional variable. `ACR_NAME` is no longer needed.
4. Push/merge the migration to `main`. `.github/workflows/deploy-azure.yml` builds the app, stages a code package, smoke-tests it, and deploys it to the Flex Consumption app. No Docker build or registry login occurs.
5. In GitHub secrets, set `APP_URL` to the Function App origin and retain `CRON_SECRET`. The `daily-cron.yml` and `purge-files.yml` workflows call `/api/cron/daily` and `/api/cron/purge-files` on that origin.
6. Test `https://<function-app>.azurewebsites.net/api/health`, sign-in, a chat request, file handling, and OAuth/webhook callbacks. Update Supabase Auth redirect URLs, Paystack webhook URLs, connector/provider callback URLs, and any custom DNS to the new origin.

## Safe cutover and cleanup

Keep the old Container App and ACR until the Function App passes the checks above and all callback URLs have been updated. Then, in Azure Portal → Resource Group, inspect and delete only the old Container App resources and the registry if you no longer need their images. Do not delete the resource group if it contains the new Function App, its Storage account, Supabase-related resources, or anything else you want to keep. No live Azure resources are deleted by the repository workflow.

## Azure OpenAI (optional)

If you use Azure OpenAI, set `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_DEPLOYMENT` as Function App settings; the Azure OpenAI key is stored encrypted per account. Monitor that separate model resource closely because it can consume student credit independently of Functions.

## Validation note

The repository build and adapter smoke tests run in CI, but the deployment has not been exercised against your Azure subscription from this session. Verify the first deployment and app settings in Azure before removing the prior host.
