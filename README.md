# HacdsDeFi

[简体中文](README.zh.md) | [English](README.md) | [Türkçe](README.tr.md)

hacds is a DeFi protocol on the Hacash mainnet: one HVM contract, an off-chain indexer, and a cold/hot-separated wallet console.

## There is no single point of failure

> This protocol has no centralised server dependency and no Admin Key. hacds.com is merely one globally accelerated web UI.
> If this site goes down, is censored, or is compromised, download our open-source PC desktop client immediately.
> As long as the Hacash mainnet keeps producing blocks and at least one open-source PC wallet is running,
> the contract keeper renews storage keys automatically and swaps and lending keep working.
> What we deliver is not a website, but a full node you can bring back to life on any server.

**What this means:**

- The website is just one entry point — shut it down and the protocol keeps running
- All server-side code (node / indexer / build service / keeper) is open source; anyone can run their own
- The contract has no admin functions — we cannot modify it or shut it down either
- The keeper is permissionless — anyone can renew keys and keep the protocol alive

See **[Reproducing from source](从源码重现项目.md)**.

> **Current version: #4000, deployed to mainnet on 2026-11-18.**
> Both the legacy #2000 (inscription design) and the first #3000 round are retired — see "Legacy versions" below.
> Legacy source is kept under the git tag [`v2000-legacy`](../../releases/tag/v2000-legacy), for reference only.

## Download

| Platform | File | Notes |
|---|---|---|
| PC | `HacdsDeFi-Setup-<version>-x64-fullnode.exe` | Installer, bundles the full node |
| PC | `HacdsDeFi-<version>-x64-fullnode.exe` | Portable |
| Android | `HacdsDeFi-<version>-arm64.apk` | arm64; must allow install from unknown sources |

See [Releases](../../releases/latest) for the current version. You can also build from source:

```bash
cd wallet-app && npm install && npm start
```

## Core parameters

| Item | Value |
|---|---|
| Asset | hacds (serial **4000**, decimal **0**) |
| Supply | 5,963,298,700,000,000 (fixed; no mint function exists) |
| Contract address | `bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h` (nonce=5, **deployed**) |
| Vault dividend contract B | `duEkx1E3owCP2VhTq6LzvLUGeMJpjZXm4` (nonce=4, `TREASURY` points here) |
| Equity asset | HACDS-SHARE (serial **4001**, supply 10,000, issuer is the deployer address) |
| Deployer | `15fv6cNEapTNqYhigMPr38pC1XRKn3Wh5q` |
| Admin | **None** (contract is immutable, un-pausable, no self-destruct) |
| Oracle | **None** (the contract reads diamond genes on-chain and scores them itself) |

Full parameters are in the whitepaper [Appendix A](Whitepaper/HacdsDeFi-Whitepaper.en.md); every number is a constant in the contract source.

### Legacy versions

| Version | serial | Contract address | Status |
|---|---|---|---|
| #2000 (inscription design) | 2000 | `VKNwXFFMCEn9XfMrhyHhd5rHqBnEyM3m1` | Retired; all user assets redeemed |
| #3000 (first mainnet round) | 3000 / 3001 | `T1A8kaeWqK6wMUw5UMHCA6tMQ1iBdECyH` | Void; equity issuance parameters were misconfigured and shares locked |
| **#4000 (current)** | **4000 / 4001** | `bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h` | **Running** |

> ⚠️ Why #3000 was voided is worth recording: when the equity asset was issued,
> `issuer` was set to the vault contract address. Hacash's `AssetCreate` credits supply
> **directly to the issuer's balance and never fires any contract hook** — so the on-chain
> balance read 10,000 while the contract's `sh:` share ledger stayed at 0, and `PermitAsset`
> never allowed a transfer out. The shares could never move again. serials cannot be reused,
> so the whole thing had to be redeployed under new numbers.
> Full account in whitepaper §5.2.
> **Lesson: `issuer` answers "where was the asset born", not "who manages it".**

## Layout

| Path | Contents |
|---|---|
| `hacds_exchange/HacdsDeFi3000.fitsh` | Contract A source (fitsh, runs on the HVM).<br>Filename carried over from #3000; the contents are #4000 |
| `hacds_exchange/vault.fitsh` | Contract B source (vault dividend) |
| `hacds_exchange/_build_v30/` | Contract A build artifacts (deploy.json / contractmap / manifest) |
| `hacds_exchange/_build_vault/` | Contract B build artifacts |
| `hacds_exchange/score_sum.rs` | Scoring kernel source (RV64IM) |
| `hacds_exchange/score_sum_opt.hcf1` | Pre-compiled optimised kernel (2,026 B, **this is what was deployed**) |
| `hacds_exchange/HacdsDeFi3000-经济设计-定稿.md` | Economic design (reader-facing) |
| `hacds_exchange/发行参数-正式.md` | Deployment parameters |
| `hacds_exchange/indexer/` | Off-chain indexer + keeper + transaction build service |
| `wallet-app/` | Wallet + DeFi console (Electron) |
| `android-app/` | Wallet + DeFi console (Android, native Kotlin/Compose) |
| `hacds.com/` | Website (static site + Cloudflare Worker reverse proxy) |
| `Whitepaper/` | Whitepaper, user guide, RPC docs (zh / en / tr, md + pdf) |
| `安全审计/` | Pre-launch security audit reports and working papers |
| `hacds_exchange/oracle/` | Legacy oracle source (#2000 archive, **not used by #4000**) |

### Why the pre-compiled kernel is the default

The transaction size limit is `max_tx_size = 16,384` bytes (a compile-time constant).
Compiling `score_sum.rs` from source yields a 3,700 B kernel, pushing the deploy action
to 17,872 B — over the limit. The pre-compiled `score_sum_opt.hcf1` is only 2,026 B,
producing a 16,200 B artifact. The two are **algorithmically equivalent** — 585 test cases
(n=1 boundary, random n=2..8, full load at n=200) produce identical output.

To rebuild the kernel yourself: `sh build-v3000.sh --rebuild-kernel` (may exceed the limit).

## Components

**Contract** (`HacdsDeFi3000.fitsh`)

One contract carries four capabilities:

- **AMM**: hacds ↔ HAC constant product, 0.5% fee (80% to LPs / 20% to reserve)
- **HACD minting**: deposit diamonds to mint hacds; genes are read on-chain and scored across 5 dimensions, **100% with no haircut**
- **Lending**: borrow HAC against hacds collateral, 50% LTV, 160% liquidation line, utilisation-based floating rate 2%–46%
- **Vault**: fee collection; anyone may trigger the sweep

**No admin**: nobody can pause the contract, change parameters, or move user assets.
Parameters are compile-time constants and cannot be changed after deployment.

**Bad debt**: a six-tier waterfall (reserve → treasury → LP rewards → 30% of LP principal → global hcut → deficit).
In extreme cases all depositors share proportionally; **hcut only ever decreases**.

**Indexer** (`hacds_exchange/indexer/hacds_indexer.py`)

The contract cannot enumerate addresses, so an off-chain ledger is built by scanning blocks.
It exposes `GET /watchlist` to wallets, plus `/backing` for ops to monitor
"internal contract points vs real on-chain balance".

**Keeper** (`hacds_keeper.py`)

Permissionless renewal of ledger storage keys. Hacash contract storage has a lease;
expired keys are physically deleted. Anyone may call `rent_keys` to renew and collect a
reward (0.07 HAC per key, paid from `tre:hac`).

**Transaction build service** (`hacds_build_server.py`)

Backs the website's `/api/build`. **It does not sign, does not broadcast, holds no private key** —
it only encodes contract call parameters into an unsigned transaction body for the wallet to sign.

**Wallet + DeFi console** (`wallet-app/`, `android-app/`)

The cold side builds and signs offline; the hot side queries and broadcasts. The private key never touches the network.
Available in Chinese, English and Turkish.

## Deployment

### Server side

```bash
# Indexer (listens on 127.0.0.1:8124 by default, read-only)
python3 hacds_exchange/indexer/hacds_indexer.py serve --node http://<node>:8082

# Transaction build service (127.0.0.1:8125 by default)
# The contract address defaults to mainnet bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h; usually no need to pass it
python3 hacds_exchange/indexer/hacds_build_server.py \
    --node http://<node>:8082 \
    --txbuild /opt/hacash_fullnode/target/release/hacds_txbuild

# Keeper (renews the storage keys of contracts A and B)
export HACDS_KEEPER_KEY_HEX=<64-hex private key>
python3 hacds_exchange/indexer/hacds_keeper.py \
    --node http://<node>:8082 \
    --contract bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h
```

Further reading:

- Indexer: [`部署说明-索引器.md`](hacds_exchange/indexer/部署说明-索引器.md)
- Build service: [`部署说明-构建服务.md`](hacds_exchange/indexer/部署说明-构建服务.md)

### Wallets

```bash
cd wallet-app
npm install
npm start          # run in development
npm run dist       # package
```

```bash
cd android-app
./build-engine.sh both
./gradlew :app:assembleRelease
```

> Before packaging, confirm that `wallet-app/bin/hacds_txbuild.exe` and
> `android-app/.../libhacds_txbuild.so` were built **after 2026-10-26** — older engines
> do not support the certificate-free HACD path used by #4000.
> Verify with `sha256sum -c SHA256SUMS.txt`.

## Security

- **The private key never touches disk and never enters argv**: it is passed to the child
  process via the `HACDS_SIGN_KEY_HEX` environment variable, so it does not appear in `ps`
  or the process list.
  ⚠ **Residual risk, stated plainly**: environment variables are visible to
  **other processes running as the same user** (on Linux, read `/proc/<pid>/environ`;
  on Windows the corresponding permissions apply). This defends against log leakage,
  process-list leakage and crash dumps — it does **not** defend against other programs on
  the same machine under the same user. That is precisely why cold/hot separation matters:
  the signing machine runs nothing else.
- **No admin on the contract**: no pause switch, and nobody can change parameters or move assets
- **The vault is a contract, not a wallet**: protocol revenue is routed by the `TREASURY`
  constant to the vault dividend contract B (`duEkx1E3…`), where on-chain code distributes
  it by staked share. Nobody can withdraw it unilaterally. The distribution rules are
  compile-time constants and are visible on-chain.

The full threat model and fixed items are in [`安全审计/`](安全审计/).

## Audits

In chronological order:

| Round | Date | Verdict |
|---|---|---|
| Pre-launch audit | 2026-10-25 | 4 blockers / 5 high / 16 medium |
| Final review | 2026-10-27 | All previous blockers fixed; 2 new blockers found (fixed); no blockers remain in code |
| Round 4 | 2026-11-12 | Fix verification |
| **Round 5 (No-Go)** | **2026-11-15** | **3 blockers / 12 high / ~18 medium; recommended against launch** |
| Fix closure | 2026-11-15 | 15 hard gates fixed one by one, 14 of them outside the contract |
| Release prep | 2026-11-18 | Mainnet deployment checklist and final verification |

Reports (chronological):

1. [Pre-launch audit 2026-10-25](安全审计/上线前安全审计报告-2026-10-25.md)
2. [Final review 2026-10-27](安全审计/上线前安全审计报告-2026-10-27-终审.md)
3. [Round 4, 2026-11-12](安全审计/上线前安全审计报告-2026-11-12.md)
4. [**Round 5, 2026-11-15 (No-Go)**](安全审计/上线前安全审计报告-2026-11-15.md)
5. [Fix list, 2026-11-15](安全审计/修复清单-2026-11-15.md)
6. [Rebuild verification, 2026-11-15](安全审计/重编译验证-2026-11-15.md)
7. [Fix progress, 2026-11-15](安全审计/修复进度-2026-11-15.md)
8. [Mainnet deployment checklist, 2026-11-18](安全审计/主网部署清单-2026-11-18.md)
9. [Release prep, 2026-11-18](安全审计/发布前准备-2026-11-18.md)

[Working papers](安全审计/工作底稿/)

> **Why round 5 was a No-Go**: the core issue was not yet another injection point, but that
> "the deployment artifacts on disk cannot be shown to come from the current source, and the
> self-check script used to prove it discards every verification result on a key branch."
> The contract has no admin, cannot be upgraded, and sits close to the 16,384 B limit — a bad
> deployment is irreversible. What this round caught was **a broken verification chain**, and
> every fix landed outside the contract (rebuild, fix the self-check, unify the docs).
>
> **Testing**: `hacds_exchange/测试报告-v2.md` (includes the 11-15 lending/liquidation live test
> and the full 11-17/18 vault dividend contract B test). Historical versions in `_test/历史报告/`.

> **Build** (`fitshc` v1.3.0): contract A's `action` is 16,200 B and contract B's is 2,333 B
> (both limits 16,384). Authoritative values in `_build_*/manifest.json`; self-check script
> `_test/verify_build.py`. Binary fingerprints in [`SHA256SUMS.txt`](SHA256SUMS.txt).
>
> Deployment prerequisites: node **≥ v1.3.0** and block height **≥ 800,000**.
> Gene reads go through ACTVIEW `hacd_number_batch` / `hacd_visual_gene_batch`
> (the `hacd_info` built-in mentioned in earlier docs is no longer used; that description is outdated).

## Fixed historical issues

These were shortcomings listed in public audits. All are now fixed. The record is kept so it can be checked against the audit reports.

| Issue | Status | How it was fixed |
|---|---|---|
| Plaintext HTTP end to end | ✅ Fixed | All services are on TLS; `http://` forces a 301 redirect to HTTPS. Only the server-internal `127.0.0.1` loopback remains plaintext (it never leaves the NIC) |
| Website had no CSP | ✅ Fixed | Added a full Content-Security-Policy: `default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `upgrade-insecure-requests` |
| Android biometrics not bound to Keystore | ✅ Fixed | Master key uses `setUserAuthenticationRequired(true)` with `CryptoObject(cipher)` binding and `setInvalidatedByBiometricEnrollment(true)`. Class 2 (weak biometric) devices fall back to an unauthenticated key with an explicit warning — forcing a strong key there would lock the private key in hardware permanently |
| Indexer was single-threaded | ✅ Fixed | Switched to `ThreadingHTTPServer` with a `BoundedSemaphore(16)` concurrency cap. Previously `watchlist` issued 3 serial sandboxcalls per address (up to 4,050 s worst case), so a single slow request could blind `/health` |

## Known limitations

These are **design trade-offs**, not outstanding work:

| Item | Notes |
|---|---|
| The contract cannot be upgraded | Bugs cannot be fixed. That is the cost of "no admin", and also the source of trust |
| Redemption is one diamond at a time | Deposits accept up to 200; redemption accepts only 1. Per-diamond premium pricing plus partial-failure rollback is too risky in an immutable contract |
| hacds has no mint path | Supply is fixed at 5,963,298,700,000,000 and never increases after issuance |

## License

MIT, see [LICENSE](LICENSE).

---

> The earlier "HACD inscription" design is retired (it was listed on xeggex.com and nonkyc.io before trading was suspended).
> The current design is the rewritten contract.
