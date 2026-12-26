# Used only on hosts with an explicit, local release/windows-network.json.
# This script manages an IPv4 alias only. Never start the web server elevated.
param([switch]$CheckOnly, [switch]$Apply)
$ErrorActionPreference = 'Stop'
$address = '192.168.1.3'
$gateway = '192.168.1.1'
$config = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'release/windows-network.json') | ConvertFrom-Json
$wired = [guid]$config.ethernet
$wireless = [guid]$config.wifi
if ($wired -eq $wireless -or $config.gatewayMac -notmatch '^([0-9A-F]{2}-){5}[0-9A-F]{2}$') {
    throw 'Invalid Wallet network configuration.'
}

function Get-WalletAddressPlan {
    $adapters = @(Get-NetAdapter -Physical | Where-Object {
        ([guid]$_.InterfaceGuid -eq $wired -and $_.InterfaceType -eq 6) -or
        ([guid]$_.InterfaceGuid -eq $wireless -and $_.InterfaceType -eq 71)
    } | Sort-Object InterfaceType)
    $ips = @(Get-NetIPAddress -AddressFamily IPv4 -PolicyStore ActiveStore)
    $owners = @($ips | Where-Object IPAddress -eq $address)
    $saved = @(Get-NetIPAddress -AddressFamily IPv4 -PolicyStore PersistentStore |
        Where-Object IPAddress -eq $address)
    $ethernet = $adapters | Where-Object InterfaceType -eq 6
    if ($saved.Count -ne 1 -or $saved[0].InterfaceIndex -ne $ethernet.ifIndex -or $owners.Count -gt 1) {
        throw "Expected a single persistent Ethernet alias for $address. Check the adapter settings."
    }
    foreach ($ip in ($owners + $saved)) {
        if ($ip.InterfaceIndex -notin $adapters.ifIndex -or $ip.PrefixOrigin -ne 'Manual' -or
            !$ip.SkipAsSource -or $ip.PrefixLength -ne 24 -or $ip.AddressState -eq 'Duplicate') {
            throw "Refusing to change an unmanaged or conflicting address ($address)."
        }
    }
    $owner = $owners | Select-Object -First 1
    $routes = @(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0')
    $eligible = @(foreach ($adapter in $adapters) {
        $index = $adapter.ifIndex
        if ($adapter.Status -ne 'Up' -or !($routes | Where-Object {
            $_.InterfaceIndex -eq $index -and $_.NextHop -eq $gateway -and $_.State -eq 'Alive'
        })) { continue }
        $primary = $ips | Where-Object {
            $_.InterfaceIndex -eq $index -and $_.PrefixOrigin -eq 'Dhcp' -and
            $_.IPAddress -like '192.168.1.*' -and $_.PrefixLength -eq 24 -and
            $_.AddressState -eq 'Preferred' -and !$_.SkipAsSource
        } | Select-Object -First 1
        if (!$primary) { continue }
        # A matching subnet alone is common on unrelated Wi-Fi networks.
        $router = Get-NetNeighbor -InterfaceIndex $index -AddressFamily IPv4 -IPAddress $gateway -ErrorAction SilentlyContinue
        if (!$router -or $router.State -in 'Unreachable','Incomplete') {
            & "$env:SystemRoot\System32\ping.exe" -4 -n 1 -w 600 -S $primary.IPAddress $gateway | Out-Null
            $router = Get-NetNeighbor -InterfaceIndex $index -AddressFamily IPv4 -IPAddress $gateway -ErrorAction SilentlyContinue
        }
        if ($router.LinkLayerAddress -ne $config.gatewayMac -or $router.State -in 'Unreachable','Incomplete') { continue }
        [pscustomobject]@{ Index = $index; Primary = $primary.IPAddress; Name = $adapter.Name }
    })
    if (!$eligible.Count) { throw 'Connect Ethernet or Wi-Fi to the configured Wallet home network.' }
    # Keep the existing healthy owner when both connections are up.
    $target = $eligible | Where-Object { $_.Index -eq $owner.InterfaceIndex } | Select-Object -First 1
    if (!$target) { $target = $eligible[0] }
    $ready = $owner.InterfaceIndex -eq $target.Index -and $owner.AddressState -eq 'Preferred'
    [pscustomobject]@{ Target = $target; Owner = $owner; Ready = $ready }
}

function Invoke-WalletNetworkChange {
    & "$env:SystemRoot\System32\netsh.exe" interface ipv4 @args | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Failed to change Wallet address ($args)." }
}

function Test-WalletAliasInUse($index, $primary) {
    & "$env:SystemRoot\System32\ping.exe" -4 -n 2 -w 750 -S $primary $address | Out-Null
    $replied = $LASTEXITCODE -eq 0
    $peer = Get-NetNeighbor -InterfaceIndex $index -AddressFamily IPv4 -IPAddress $address -ErrorAction SilentlyContinue
    return $replied -or ($peer -and $peer.LinkLayerAddress -and $peer.LinkLayerAddress -ne '00-00-00-00-00-00')
}

function Move-WalletAlias($plan) {
    $index = $plan.Target.Index
    $old = $plan.Owner.InterfaceIndex
    if ($index -eq $old) { throw "Address $address is not ready. Wait for network initialization and retry." }
    $interface = Get-NetIPInterface -AddressFamily IPv4 -InterfaceIndex $index
    if ($interface.Dhcp -ne 'Enabled' -or $interface.DadTransmits -lt 1) {
        throw 'DHCP and duplicate address detection must be enabled.'
    }
    $connections = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
    if (@($connections.GetActiveTcpListeners() + $connections.GetActiveUdpListeners() |
        Where-Object { $_.Address.ToString() -eq $address }).Count) {
        throw "Stop the service bound to $address before moving it."
    }
    $removed = $false
    $added = $false
    $coexistenceSet = $false
    $coexistenceWasDisabled = (& "$env:SystemRoot\System32\netsh.exe" interface ipv4 show interface interface=$index store=active |
        Out-String) -match 'DHCP/Static IP coexistence\s*:\s*disabled'
    try {
        # ActiveStore only. The original Ethernet assignment survives reboot.
        if ($old) {
            Invoke-WalletNetworkChange delete address name=$old address=$address store=active
            $removed = $true
        }
        if (Test-WalletAliasInUse $index $plan.Target.Primary) {
            throw "Another device may be using $address. No alias added."
        }
        Invoke-WalletNetworkChange set interface interface=$index dhcpstaticipcoexistence=enabled store=active
        $coexistenceSet = $true
        Invoke-WalletNetworkChange add address name=$index address=$address mask=255.255.255.0 skipassource=true store=active
        $added = $true
        for ($i = 0; $i -lt 20; $i++) {
            Start-Sleep -Milliseconds 500
            $ip = Get-NetIPAddress -InterfaceIndex $index -AddressFamily IPv4 -IPAddress $address -ErrorAction SilentlyContinue
            if ($ip.AddressState -eq 'Preferred') { break }
            if ($ip.AddressState -eq 'Duplicate') { throw "Duplicate IPv4 address $address." }
        }
        $after = Get-WalletAddressPlan
        if (!$after.Ready -or $after.Target.Index -ne $index -or $after.Target.Primary -ne $plan.Target.Primary -or
            (Get-NetIPInterface -InterfaceIndex $index -AddressFamily IPv4).Dhcp -ne 'Enabled') {
            throw 'Wallet address or original network changed during configuration.'
        }
    } catch {
        if ($added) { Invoke-WalletNetworkChange delete address name=$index address=$address store=active }
        if ($coexistenceSet -and $coexistenceWasDisabled) {
            Invoke-WalletNetworkChange set interface interface=$index dhcpstaticipcoexistence=disabled store=active
        }
        if ((Get-NetIPInterface -InterfaceIndex $index -AddressFamily IPv4).Dhcp -ne 'Enabled') {
            Invoke-WalletNetworkChange set address name=$index source=dhcp store=active
        }
        if ($removed) {
            Invoke-WalletNetworkChange set interface interface=$old dhcpstaticipcoexistence=enabled store=active
            Invoke-WalletNetworkChange add address name=$old address=$address mask=255.255.255.0 skipassource=true store=active
        }
        throw
    }
}

$plan = Get-WalletAddressPlan
if ($CheckOnly) { return $plan }
if (!$plan.Ready) {
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        try { Move-WalletAlias $plan }
        catch {
            if ($Apply -and $_.Exception.Message -match 'Duplicate IPv4|Another device') { exit 2 }
            if ($Apply) { exit 1 }
            throw
        }
    } else {
        if ($Apply) { throw 'Administrator access is required to move the Wallet address.' }
        $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $child = Start-Process -FilePath $exe -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
            '-File', ('"' + $PSCommandPath + '"'), '-Apply') -Verb RunAs -WindowStyle Hidden -Wait -PassThru
        if ($child.ExitCode -eq 2) { throw "Another device may already be using $address. Check the router before retrying." }
        if ($child.ExitCode -ne 0) { throw "Cannot move $address. Run ensure-windows-address.ps1 as administrator to diagnose." }
    }
    $plan = Get-WalletAddressPlan
    if (!$plan.Ready) { throw "Wallet address $address is not ready." }
}
Write-Output "Wallet address $address is ready on $($plan.Target.Name)."
