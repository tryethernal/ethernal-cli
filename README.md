# ethernal-cli

CLI to sync transactions with [Ethernal](https://www.tryethernal.com).

Foundry, Truffle & Brownie artifacts are also synced through this CLI. If you are using Hardhat, use [this plugin](https://github.com/tryethernal/hardhat-ethernal).

If you are looking for more detailed doc about Ethernal: https://doc.tryethernal.com

## Installation

```bash
npm install ethernal -g
```

## Usage

### Authentication
There is no `login` command. Authentication is done through environment variables, which need to be set for every command.

Preferred: an API token. Copy it from the dashboard (Settings > Account):
```bash
export ETHERNAL_API_TOKEN=<your-token>
```

Fallback, used only if `ETHERNAL_API_TOKEN` is not set: `ETHERNAL_EMAIL` and `ETHERNAL_PASSWORD`.

Other variables: `ETHERNAL_WORKSPACE` (workspace to use when `-w` is not passed), `ETHERNAL_API_ROOT` (API URL for self-hosted instances, default `https://api.tryethernal.com`).

### Listening to transactions
This will synchronize blocks, transactions & contracts to Ethernal
The CLI will connect to the URL set on the workspace you used last.
```bash
ethernal listen
```
For blocks & transactions, the whole object returned by web3 is synchronized with Ethernal.

`listen` only synchronizes blocks mined while it is running. It does not back-fill blocks mined while it was stopped: use `ethernal sync` (below) for that.

__Options__

### -w
Connect to the specified workspace. You can also set it with the env variable `ETHERNAL_WORKSPACE`.
```bash
ethernal listen -w workspace
```

### -d
Specify which directory to watch. For several, pass them separated by spaces, or repeat `-d`
```bash
ethernal listen -d ~/solidity/project ~/solidity/project2
```

### -s
Only listen to transactions, do not watch artifacts for changes. Useful if your blockchain is not on your local environment.
Will be ignore if the ```-l``` flag is passed
```bash
ethernal listen -s
```

### -l
Only watch artifact changes, do not listen to transactions. Useful if you ran the ```ethernal listen -s``` somewhere else.
```bash
ethernal listen -l
```

### -h
Display help
```bash
ethernal listen -h
```

### Artifacts Uploading
Running the ```listen``` command in a Foundry, Truffle or Brownie project will automatically watch your artifacts, and upload the data everytime it changes. The project type is detected from `foundry.toml`, `truffle-config.js` or `brownie-config.yaml` in the watched directory.
You can also pass a path to watch with the ```-d``` flag.
```bash
ethernal listen -d ~/solidity/my-project
```
Watch multiple directories at once:
```bash
ethernal listen -d ~/solidity/my-project ~/solidity/other-project
```

By default, only the name and the ABI of the contract are going to be uploaded. If you want to use the "Storage" tab of contracts page, you'll need to have the AST uploaded as well. To do so, pass the --astUpload flag as a parameter.
ethernal listen ```--astUpload``` (this will upload the ast field, as well as the source field).

For Brownie projects, the flag ```dev_deployment_artifacts``` needs to be set to ```true``` in ```brownie-config.yaml```. Note: Brownie artifact watching currently fails with a known error in CLI 2.3.2; Foundry and Truffle are unaffected.

For Foundry projects, the CLI watches `broadcast/**/run-latest.json` (written by `forge script --broadcast`) and reads names and ABIs from `out/` through `cache/solidity-files-cache.json`, so run `forge build` first. If you see `contractName is null`, run `forge script` in verbose mode (`-vvvv`).

### Syncing a range of blocks

This will sync all blocks in a range (start and end of the range included), and their transactions. It takes two mandatory parameters: ```-f``` or ```--from``` is the first block to be synchronized, and ```-t``` or ```--to``` which is the last block. ```--from``` must be lower than ```--to```.
```bash
ethernal sync -f 1 -t 10
```
Pass ```-s``` to queue the sync server-side (the chain must be reachable by Ethernal's servers), and ```-w``` to target a specific workspace.

### Resetting a workspace

This will delete all accounts/blocks/transactions/contracts from a specific workspace
```bash
ethernal reset [workspace]
```

### [Public Explorer] Verifying a contract

It is possible to verify a contract deployed on a public explorer using `ethernal verify` with the parameters described below.
Contracts are verified using partial matches, meaning that metadata are stripped before doing the verification.

| Argument               | Shorthand | description                                                                                                                                          | Type    | Required |
|------------------------|-----------|------------------------------------------------------------------------------------------------------------------------------------------------------|---------|----------|
| --slug                 | -s        | Slug of the explorer to connect to                                                                                                                   | string  | Yes      |
| --address              | -a        | Address of the contract to verify                                                                                                                    | string  | Yes      |
| --compiler             | -c        | Solidity compiler version to use (See list here https://raw.githubusercontent.com/ethereum/solc-bin/gh-pages/bin/list.json, use "longVersion" field) | string  | Yes      |
| --name                 | -n        | Name of the contract to verify                                                                                                                       | string  | Yes      |
| --path                 | -p        | Path to the file containing the contract to verify                                                                                                   | string  | Yes      |
| --libraries            | -l        | Link external library. Format path/to/library.sol:Library1=0x1234,path/to/library.sol:Library2=0x12345                                               | string  | No       |
| --constructorArguments | -g        | Specify constructor arguments (ABI encoded)                                                                                                          | string  | No       |
| --evmVersion           | -e        | Specify EVM version (see https://docs.soliditylang.org/en/v0.8.16/using-the-compiler.html#target-options for valid options). Default to latest       | string  | No       |
| --optimizer            | -o        | Enable optimizer. Default to false                                                                                                                   | boolean | No       |
| --runs                 | -r        | Number of runs if optimizer is enabled                                                                                                               | number  | no       |

Example:
```bash
ethernal verify \
    --address="0xa4c190681d2b5cc3d86e62379e0bc94afe2282e7" \
    --slug="ethernal" \
    --path="contracts/ExampleERC20.sol" \
    --compiler="v0.8.0+commitc7dfd78e" \
    --name="ExampleERC20" \
    --optimizer=true \
    --runs=1000 \
    --evmVersion="byzantium" \
    --constructorArguments="000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000024869000000000000000000000000000000000000000000000000000000000000"
```