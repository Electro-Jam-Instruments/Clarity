// clarity-server/tests/fixtures/windowsPowerShell.js
//
// THE ENVIRONMENT A TEST STARTS WINDOWS POWERSHELL 5.1 WITH: this one, without
// PSModulePath. A test run started from PowerShell 7 (GitHub's Windows runner
// shell, or a contributor's) inherits PSModulePath with pwsh 7's own modules
// first; powershell.exe 5.1 then loads pwsh's Microsoft.PowerShell.Utility and
// has no Get-FileHash, and the installer and updater self-tests die half way
// (CI run 1). Without the variable, 5.1 builds its own from the machine's.
export const windowsPowerShellEnv = () =>
    Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'));
