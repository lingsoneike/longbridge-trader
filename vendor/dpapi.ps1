param(
  [Parameter(Mandatory = $true)][string]$Mode,
  [Parameter(Mandatory = $true)][string]$InFile,
  [Parameter(Mandatory = $true)][string]$OutFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
if ($Mode -eq 'protect') {
  $text = [IO.File]::ReadAllText($InFile, [Text.Encoding]::UTF8)
  $bytes = [Text.Encoding]::UTF8.GetBytes($text)
  $enc = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllText($OutFile, [Convert]::ToBase64String($enc), [Text.Encoding]::ASCII)
} elseif ($Mode -eq 'unprotect') {
  $b64 = [IO.File]::ReadAllText($InFile, [Text.Encoding]::UTF8)
  $enc = [Convert]::FromBase64String($b64.Trim())
  $dec = [Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllText($OutFile, [Text.Encoding]::UTF8.GetString($dec), (New-Object Text.UTF8Encoding($false)))
} else {
  throw "unknown mode: $Mode"
}
