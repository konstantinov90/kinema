# Run from an elevated Windows PowerShell under the account that owns Kinema.
param([Parameter(Mandatory)][ValidateSet('install','remove')][string]$Action)
$ErrorActionPreference = 'Stop'
$name = 'Kinema-MediaServer'
if ($Action -eq 'remove') {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    Write-Host 'Autostart removed. Restart Windows to stop any running instance.'
    exit
}
$node = (Get-Command node.exe -CommandType Application).Source
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
$start = New-ScheduledTaskAction -Execute $node -WorkingDirectory $PSScriptRoot -Argument 'server.mjs'
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $start -Trigger $trigger -Settings $settings -Principal $principal -Description 'Kinema local media server'
Write-Host 'Kinema will start on the next boot. To remove: .\Autostart.ps1 remove'
