/**
 * Transaction Signing Primitives
 *
 * Stateless, standalone functions for building and signing Amadeus transactions.
 * This module is the source of truth for the signing pipeline — both
 * TransactionBuilder and createContract().connect() delegate to these functions.
 */

import type { PrivKey } from '@noble/curves/abstract/utils'
import { bls12_381 as bls } from '@noble/curves/bls12-381'
import { sha256 } from '@noble/hashes/sha2'

import { deriveSkAndSeed64FromBase58Seed, getPublicKey } from './crypto'
import { toBase58 } from './encoding'
import { NetworkType } from './networks'
import { encode } from './serialization'
import type {
	BuildTransactionResult,
	SerializableValue,
	TransactionAction,
	UnsignedTransaction,
	UnsignedTransactionWithHash
} from './types'
import type { ContractCall } from './contracts/contract-call'

/**
 * Domain Separation Tags for transaction signatures. The domain is chain-bound
 * so a tx signed on one network cannot be replayed on another: testnet uses its
 * own DST; mainnet (and custom) keep the original. These MUST match the node's
 * `BLS12AggSig.dst_tx/0`.
 */
const TX_DST = 'AMADEUS_SIG_BLS12381G2_XMD:SHA-256_SSWU_RO_TX_'
const TX_DST_TESTNET = 'AMADEUS_SIG_BLS12381G2_XMD:SHA-256_SSWU_RO_TX_TESTNET_'

/** The transaction signing domain for a network (defaults to mainnet). */
export function txDstForNetwork(network?: NetworkType): string {
	return network === NetworkType.TESTNET ? TX_DST_TESTNET : TX_DST
}

const nonceState = { last: 0n }

/**
 * Generate a transaction nonce from the current timestamp, strictly increasing within the
 * process so two transactions built in the same millisecond never share a nonce.
 */
function generateNonce(): bigint {
	const fromClock = BigInt(Date.now()) * 1_000_000n
	nonceState.last = fromClock > nonceState.last ? fromClock : nonceState.last + 1n
	return nonceState.last
}

/**
 * Normalize a signer secret key to PrivKey format.
 * Accepts Base58 strings, raw Uint8Array, or already-derived PrivKey.
 */
export function normalizeSignerSk(signerSk: PrivKey | string | Uint8Array): PrivKey {
	if (typeof signerSk === 'string') {
		const { sk } = deriveSkAndSeed64FromBase58Seed(signerSk)
		return sk
	}
	return signerSk
}

/**
 * Build an unsigned transaction from raw contract/method/args.
 */
export function buildUnsigned(
	signerPk: Uint8Array,
	contract: string,
	method: string,
	args: SerializableValue[]
): UnsignedTransactionWithHash {
	const action: TransactionAction = {
		op: 'call',
		contract,
		function: method,
		args
	}
	const tx: UnsignedTransaction = {
		signer: signerPk,
		nonce: generateNonce(),
		action
	}
	const txEncoded = encode(tx)
	const hash = sha256(txEncoded)
	return { tx, hash }
}

/**
 * Sign an already-built unsigned transaction.
 */
export function signUnsigned(
	unsignedTx: UnsignedTransactionWithHash,
	signerSk: PrivKey | string | Uint8Array,
	network?: NetworkType
): BuildTransactionResult {
	const sk = normalizeSignerSk(signerSk)
	// Never blind-sign a caller-supplied hash: it must be the hash of the tx
	// being packed, and the key must belong to the tx signer. Otherwise an
	// unsigned object built elsewhere could carry the hash of a different
	// (e.g. larger) transaction than the one shown to the user.
	const expectedHash = sha256(encode(unsignedTx.tx))
	if (
		unsignedTx.hash.length !== expectedHash.length ||
		!unsignedTx.hash.every((byte, i) => byte === expectedHash[i])
	) {
		throw new Error('unsignedTx.hash does not match sha256(encode(unsignedTx.tx))')
	}
	const signerPk = bls.getPublicKey(sk)
	if (
		unsignedTx.tx.signer.length !== signerPk.length ||
		!unsignedTx.tx.signer.every((byte, i) => byte === signerPk[i])
	) {
		throw new Error('signer key does not match unsignedTx.tx.signer')
	}
	const signature = bls.sign(unsignedTx.hash, sk, { DST: txDstForNetwork(network) })
	return {
		txHash: toBase58(unsignedTx.hash),
		txPacked: encode({ tx: unsignedTx.tx, hash: unsignedTx.hash, signature })
	}
}

/**
 * Build and sign a transaction from raw contract/method/args.
 */
export function buildAndSignRaw(
	signerPk: Uint8Array,
	signerSk: PrivKey | string | Uint8Array,
	contract: string,
	method: string,
	args: SerializableValue[],
	network?: NetworkType
): BuildTransactionResult {
	const unsignedTx = buildUnsigned(signerPk, contract, method, args)
	return signUnsigned(unsignedTx, signerSk, network)
}

/**
 * Build an unsigned transaction from a ContractCall.
 */
export function buildUnsignedFromCall(
	signerPk: Uint8Array,
	call: ContractCall
): UnsignedTransactionWithHash {
	return buildUnsigned(signerPk, call.contract, call.method, call.args)
}

/**
 * Highest-level: derive keys from a Base58 private key and sign a ContractCall.
 *
 * This is the core function behind `TransactionBuilder.signCall()` and
 * `createContract(ABI).connect(key).method()`.
 */
export function signContractCall(
	senderPrivkey: string,
	call: ContractCall,
	network?: NetworkType
): BuildTransactionResult {
	const { seed64, sk } = deriveSkAndSeed64FromBase58Seed(senderPrivkey)
	const signerPubKey = getPublicKey(seed64)
	return buildAndSignRaw(signerPubKey, sk, call.contract, call.method, call.args, network)
}
