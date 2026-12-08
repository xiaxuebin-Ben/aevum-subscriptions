# Third-party notices

Aevum Subscriptions is MIT licensed (see [LICENSE](LICENSE)).

## Origin

This project was built from the **Aevum Starter Kit** (MIT, copyright (c) 2026 PQA Labs,
https://github.com/qday-io/aevum-starter-kit): its Foundry setup, its `@aevum-kit/aevum`
helpers (chain config, EIP-3009 signing, chunked log reads), its Next.js + RainbowKit web
shell, its relayer route and its examples were adapted into this project. The subscription
contract, keeper, plans/subscriptions pages and documentation are original work for the
Aevum Builder Challenge #1.

## Solidity libraries (`contracts/lib`)

| Project | Version | License | Source |
|---|---|---|---|
| forge-std | v1.9.6 | MIT or Apache-2.0 | https://github.com/foundry-rs/forge-std |
| OpenZeppelin Contracts | v5.1.0 | MIT | https://github.com/OpenZeppelin/openzeppelin-contracts |

## JavaScript packages (direct dependencies)

| Package | Version | License | Used in |
|---|---|---|---|
| next | 16.4.3 | MIT | web |
| react, react-dom | 19.2.0 | MIT | web |
| @rainbow-me/rainbowkit | 2.2.11 | MIT | web |
| wagmi | 2.19.5 | MIT | web |
| @tanstack/react-query | 5.90.2 | MIT | web |
| viem | 2.57.12 | MIT | web, keeper, examples, packages/aevum |
| tsx | 4.23.15 | MIT | keeper, examples (dev) |
| typescript | 5.9.3 | Apache-2.0 | all (dev) |

Their own dependencies carry their own licenses. To list them all, run `pnpm licenses list` in the repo root.
