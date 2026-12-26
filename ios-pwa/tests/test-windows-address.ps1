# Synthetic adapters. Only load the helper's read-only entry point.
$ErrorActionPreference = 'Stop'
$homeRouter = '02-01-02-03-04-05'
$routerMac = $homeRouter
$lan = [pscustomobject]@{ InterfaceGuid = [guid]::NewGuid(); InterfaceType = 6; ifIndex = 51; Name = 'Test LAN'; Status = 'Up' }
$wifiAdapter = [pscustomobject]@{ InterfaceGuid = [guid]::NewGuid(); InterfaceType = 71; ifIndex = 72; Name = 'Test WiFi'; Status = 'Up' }
$savedAlias = [pscustomobject]@{ InterfaceIndex = 51; IPAddress = '192.168.1.3'; PrefixOrigin = 'Manual'; PrefixLength = 24; SkipAsSource = $true; AddressState = 'Invalid' }
$aliasRow = $savedAlias.PSObject.Copy()
$aliasRow.AddressState = 'Preferred'

function Get-Content {
    param([switch]$Raw, $Encoding, $LiteralPath)
    @{ ethernet = $lan.InterfaceGuid; wifi = $wifiAdapter.InterfaceGuid; gatewayMac = $homeRouter } | ConvertTo-Json
}
function Get-NetAdapter { $wifiAdapter; $lan }
function Get-NetRoute {
    foreach ($adapter in $lan, $wifiAdapter) {
        [pscustomobject]@{ InterfaceIndex = $adapter.ifIndex; NextHop = '192.168.1.1'; State = 'Alive' }
    }
}
function Get-NetNeighbor { [pscustomobject]@{ LinkLayerAddress = $routerMac; State = 'Reachable' } }
function Get-NetIPAddress {
    param($PolicyStore, $IPAddress, $AddressFamily, $InterfaceIndex, $ErrorAction)
    if ($PolicyStore -eq 'PersistentStore') { return $savedAlias }
    if ($IPAddress) { return $aliasRow }
    foreach ($adapter in $lan, $wifiAdapter) {
        [pscustomobject]@{ InterfaceIndex = $adapter.ifIndex; IPAddress = "192.168.1.$($adapter.ifIndex)"
            PrefixOrigin = 'Dhcp'; PrefixLength = 24; AddressState = 'Preferred'; SkipAsSource = $false }
    }
    if ($aliasRow) { $aliasRow }
}
function Assert-WalletPlan($index, $ready) {
    $result = Get-WalletAddressPlan
    if ($result.Target.Index -ne $index -or $result.Ready -ne $ready) { throw "Unexpected target (expected $index, ready=$ready)." }
}
function Assert-WalletRejected([scriptblock]$action, $reason) {
    try { & $action } catch {
        if ($_.Exception.Message -match $reason) { return }
        throw
    }
    throw "Expected failure matching $reason"
}

$null = . (Join-Path $PSScriptRoot '../ensure-windows-address.ps1') -CheckOnly
function Get-NetIPInterface { [pscustomobject]@{ Dhcp = 'Enabled'; DadTransmits = 3 } }
function Test-WalletAliasInUse { return $conflict }
function Invoke-WalletNetworkChange { $changes.Add($args -join ' ') }
$changes = [Collections.Generic.List[string]]::new()

Assert-WalletPlan 51 $true
$lan.Status = 'Disconnected'
$aliasRow.AddressState = 'Tentative'
Assert-WalletPlan 72 $false
$conflict = $true
Assert-WalletRejected { Move-WalletAlias (Get-WalletAddressPlan) } 'Another device'
if ($changes.Count -ne 3 -or $changes[0] -notlike 'delete address name=51 *' -or
    $changes[2] -notlike 'add address name=51 *store=active') { throw 'Conflict rollback failed.' }
$aliasRow.InterfaceIndex = 72
$aliasRow.AddressState = 'Preferred'
Assert-WalletPlan 72 $true
$lan.Status = 'Up'
Assert-WalletPlan 72 $true
$wifiAdapter.Status = 'Disconnected'
Assert-WalletPlan 51 $false
$aliasRow.AddressState = 'Duplicate'
Assert-WalletRejected { Get-WalletAddressPlan } 'conflicting address'
$aliasRow.PrefixOrigin = 'Dhcp'
$aliasRow.AddressState = 'Preferred'
Assert-WalletRejected { Get-WalletAddressPlan } 'unmanaged'
$aliasRow = $null
Assert-WalletPlan 51 $false
$routerMac = '02-06-07-08-09-10'
Assert-WalletRejected { Get-WalletAddressPlan } 'home network'
Write-Output 'PASS Ethernet, Wi-Fi, dual connection, switching, rollback, conflicts, DHCP protection and foreign network'
