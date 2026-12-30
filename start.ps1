# Qualys web chat: Open WebUI (http://127.0.0.1:8080) + Qualys MCP (loopback only, read-only).
# shortcut: local HTTP demo, put it behind HTTPS before exposing it to other machines.
$ErrorActionPreference = 'Stop'

# Outside OneDrive: the chat database must not be synced.
if (-not $env:DATA_DIR) { $env:DATA_DIR = "$env:LOCALAPPDATA\qualys-chat\sem-login" }
New-Item -ItemType Directory -Force $env:DATA_DIR | Out-Null
$env:PYTHONUTF8 = '1'

if (-not $env:QUALYS_PASSWORD) {
    Write-Host 'Login do Qualys (a senha nao aparece ao digitar)' -ForegroundColor Cyan
    $user = Read-Host 'Usuario'
    $pass = Read-Host 'Senha' -AsSecureString
    $env:QUALYS_USERNAME = $user
    $env:QUALYS_PASSWORD = [Net.NetworkCredential]::new('', $pass).Password
}
# First run only: Open WebUI saves the key and connections; later changes are made on its Connections page.
$firstRun = -not (Test-Path "$env:DATA_DIR\webui.db")
$url = $env:LITELLM_BASE_URL
if ($firstRun -and -not $url) { $url = Read-Host 'Endereco do LiteLLM (https://.../v1)' }
$key = $env:LITELLM_API_KEY
if ($firstRun -and -not $key) {
    $key = [Net.NetworkCredential]::new('', (Read-Host 'Chave do LiteLLM' -AsSecureString)).Password
}
Write-Host 'Subindo o chat. Quando terminar, abra http://127.0.0.1:8080' -ForegroundColor Green
$env:QUALYS_MCP_DENY_WRITE = '1'
$env:QUALYS_MCP_ALLOWED_MODULES = 'vm,pc,pm,etm,was,asset,tc,ca,cs,csam,fim,edr,doctor'
$mcp = Start-Process uvx -NoNewWindow -PassThru -ArgumentList '--python 3.12 --from qualys-cli-mcp==1.0.0 qualys-cli-mcp --transport streamable-http --host 127.0.0.1 --port 8765'
# The web app never needs the Qualys password.
Remove-Item Env:QUALYS_USERNAME, Env:QUALYS_PASSWORD -ErrorAction SilentlyContinue

$env:DEFAULT_LOCALE = 'pt-BR'
# shortcut: no login, everyone is admin. Never expose this data folder on a server; use a fresh one with login there.
$env:WEBUI_AUTH = 'False'
$env:ENABLE_OLLAMA_API = 'False'
$env:OPENAI_API_BASE_URLS = $url
$env:OPENAI_API_KEYS = $key
$env:OPENAI_API_CONFIGS = '{"0":{"enable":true,"model_ids":["claude-local-qwen3.8-128b"]}}'
$env:DEFAULT_MODELS = 'claude-local-qwen3.8-128b'
$env:DEFAULT_MODEL_METADATA = '{"toolIds":["server:mcp:qualys"]}'
# access_grants '*': every approved user may use the Qualys tools.
$env:TOOL_SERVER_CONNECTIONS = '[{"type":"mcp","url":"http://127.0.0.1:8765/mcp","path":"","auth_type":"none","key":"","config":{"enable":true,"access_grants":[{"principal_type":"user","principal_id":"*","permission":"read"}]},"info":{"id":"qualys","name":"Qualys","description":"Consultas ao Qualys (somente leitura)"}}]'
try {
    Push-Location $env:DATA_DIR      # .webui_secret_key is written to the current folder
    uvx --python 3.12 open-webui@0.14.0 serve --host 127.0.0.1 --port 8080
} finally {
    Pop-Location
    taskkill /T /F /PID $mcp.Id | Out-Null
}
