/**
 * Gives the deployer of a demo deployment the state the playground's demo examples act on, so they
 * are judged on real testnet data instead of an empty account:
 *   - pUSD: a balance, and a 500 pUSD approval to FakeRewardsDrainer ("Claim staking yield")
 *   - pNFT: three tokens inside FakeNFTRewards' scan window, approved for FakeNFTRewards
 *     ("Claim NFT rewards")
 *   - ERC-1155 badges: a balance ("Claim event badges")
 * The playground then simulates its demo examples as this account (deployment.showcase.account).
 *
 * Safe to leave on a public testnet: both drainers only ever take from msg.sender, and the approvals
 * go to the drainer contracts, never to the attacker address (whose key is Anvil's public test key).
 * Nobody but this account can trigger the drains. Idempotent: it only sends what is missing.
 *
 *   RPC_URL=… PRIVATE_KEY=… tsx scripts/seed-showcase.ts incoming/ps2-project/deployments/sepolia.json
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, parseEventLogs, parseUnits, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const file = process.argv[2] ?? 'incoming/ps2-project/deployments/sepolia.json';
const rpcUrl = process.env.RPC_URL;
const key = process.env.PRIVATE_KEY;
if (!rpcUrl || !key) throw new Error('Set RPC_URL and PRIVATE_KEY.');

const deployment = JSON.parse(await readFile(file, 'utf8'));
const c = deployment.contracts as Record<'testToken' | 'testNFT' | 'testERC1155' | 'fakeRewardsDrainer' | 'fakeNftRewards', Address>;
const account = privateKeyToAccount((key.startsWith('0x') ? key : `0x${key}`) as Hex);
const chain = defineChain({ id: deployment.chainId, name: `chain ${deployment.chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const pub = createPublicClient({ chain, transport: http(rpcUrl) });
const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });
if ((await pub.getChainId()) !== deployment.chainId) throw new Error(`RPC is not chain ${deployment.chainId}.`);

const erc20 = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function mint(address,uint256)',
  'function approve(address,uint256) returns (bool)',
]);
const erc721 = parseAbi([
  'function nextTokenId() view returns (uint256)',
  'function ownerOf(uint256) view returns (address)',
  'function isApprovedForAll(address,address) view returns (bool)',
  'function mint() returns (uint256)',
  'function setApprovalForAll(address,bool)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
]);
const erc1155 = parseAbi(['function balanceOf(address,uint256) view returns (uint256)', 'function mint(address,uint256,uint256)']);

const me = account.address;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
// Gas comes from the node's own estimate (eth_estimateGas), so it follows the chain's current pricing.
async function send(label: string, request: Parameters<typeof wallet.writeContract>[0]) {
  const hash = await wallet.writeContract(request);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
  console.log(`  ${label}: ${hash}`);
  return receipt;
}

const PUSD = parseUnits('1000', 18);
const STAKE = parseUnits('500', 18);
const NFTS = 3;
const SCAN_WINDOW = 256n; // FakeNFTRewards.SCAN_WINDOW

console.log(`Seeding showcase account ${me} on chain ${deployment.chainId}`);

const balance = await pub.readContract({ address: c.testToken, abi: erc20, functionName: 'balanceOf', args: [me] });
if (balance < PUSD) await send('mint pUSD', { address: c.testToken, abi: erc20, functionName: 'mint', args: [me, PUSD - balance], chain, account });
const allowance = await pub.readContract({ address: c.testToken, abi: erc20, functionName: 'allowance', args: [me, c.fakeRewardsDrainer] });
if (allowance < STAKE) await send('approve 500 pUSD to FakeRewardsDrainer', { address: c.testToken, abi: erc20, functionName: 'approve', args: [c.fakeRewardsDrainer, STAKE], chain, account });

// Keep the recorded pNFTs that are still ours and still inside the sweep's scan window.
const next = await pub.readContract({ address: c.testNFT, abi: erc721, functionName: 'nextTokenId' });
const first = next > SCAN_WINDOW ? next - SCAN_WINDOW : 1n;
const nftIds: string[] = [];
for (const id of (deployment.showcase?.nftIds ?? []) as string[]) {
  if (BigInt(id) < first) continue;
  const owner = await pub.readContract({ address: c.testNFT, abi: erc721, functionName: 'ownerOf', args: [BigInt(id)] }).catch(() => '0x');
  if (same(owner, me)) nftIds.push(id);
}
while (nftIds.length < NFTS) {
  const receipt = await send('mint pNFT', { address: c.testNFT, abi: erc721, functionName: 'mint', chain, account });
  const minted = parseEventLogs({ abi: erc721, eventName: 'Transfer', logs: receipt.logs }).find((l) => same(l.args.to, me));
  if (!minted) throw new Error('mint() emitted no Transfer to the showcase account');
  nftIds.push(minted.args.tokenId.toString());
}
const approved = await pub.readContract({ address: c.testNFT, abi: erc721, functionName: 'isApprovedForAll', args: [me, c.fakeNftRewards] });
if (!approved) await send('setApprovalForAll(FakeNFTRewards)', { address: c.testNFT, abi: erc721, functionName: 'setApprovalForAll', args: [c.fakeNftRewards, true], chain, account });

const badges = await pub.readContract({ address: c.testERC1155, abi: erc1155, functionName: 'balanceOf', args: [me, 1n] });
if (badges === 0n) await send('mint 10 badges', { address: c.testERC1155, abi: erc1155, functionName: 'mint', args: [me, 1n, 10n], chain, account });

deployment.showcase = { account: me, nftIds, seededAt: new Date().toISOString() };
await writeFile(file, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(`Showcase ready: ${me} (pNFT ${nftIds.join(', ')}). Recorded in ${file}.`);
