import { describe, expect, it } from 'vitest'

import { fromAtomicAma } from '../conversion'
import {
	deriveSkAndSeed64FromBase58Seed,
	generateKeypair,
	getPublicKey,
	secretKeyToSeedBase58
} from '../crypto'
import { fromBase58 } from '../encoding'
import { detectInputType } from '../mnemonic'
import { encode } from '../serialization'
import { buildUnsigned, signUnsigned } from '../signing'

const BLS_R = BigInt('0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001')

function scalarBytes(value: bigint): Uint8Array {
	const out = new Uint8Array(32)
	let v = value
	for (let i = 31; i >= 0; i--) {
		out[i] = Number(v & 0xffn)
		v >>= 8n
	}
	return out
}

describe('signUnsigned integrity', () => {
	const kp = generateKeypair()
	const { seed64, sk } = deriveSkAndSeed64FromBase58Seed(kp.privateKey)
	const signerPk = getPublicKey(seed64)
	const benign = buildUnsigned(signerPk, 'Coin', 'transfer', [
		fromBase58(kp.publicKey),
		'AMA',
		1_000_000_000n
	])
	const other = buildUnsigned(signerPk, 'Coin', 'transfer', [
		fromBase58(kp.publicKey),
		'AMA',
		999_999_000_000_000n
	])

	it('rejects a hash that does not match the tx being packed', () => {
		expect(() => signUnsigned({ tx: benign.tx, hash: other.hash }, sk)).toThrow(
			'does not match'
		)
		expect(() => signUnsigned({ tx: benign.tx, hash: new Uint8Array(0) }, sk)).toThrow(
			'does not match'
		)
	})

	it('rejects a key that does not belong to tx.signer', () => {
		const otherKp = generateKeypair()
		const { sk: otherSk } = deriveSkAndSeed64FromBase58Seed(otherKp.privateKey)
		expect(() => signUnsigned(benign, otherSk)).toThrow('does not match unsignedTx.tx.signer')
	})

	it('still signs a consistent unsigned tx', () => {
		expect(signUnsigned(benign, sk).txHash).toBeTruthy()
	})
})

describe('secretKeyToSeedBase58 scalar range', () => {
	it('rejects 0, r and r + 1 instead of remapping them modulo r', () => {
		expect(() => secretKeyToSeedBase58(scalarBytes(0n))).toThrow('out of range')
		expect(() => secretKeyToSeedBase58(scalarBytes(BLS_R))).toThrow('out of range')
		expect(() => secretKeyToSeedBase58(scalarBytes(BLS_R + 1n))).toThrow('out of range')
	})

	it('accepts 1 and r - 1', () => {
		expect(secretKeyToSeedBase58(scalarBytes(1n))).toBeTruthy()
		expect(secretKeyToSeedBase58(scalarBytes(BLS_R - 1n))).toBeTruthy()
	})
})

describe('detectInputType BIP39 lengths', () => {
	it('recognises 15, 18 and 21 word phrases as mnemonics', () => {
		for (const count of [12, 15, 18, 21, 24]) {
			expect(detectInputType(Array(count).fill('abandon').join(' '))).toBe('mnemonic')
		}
	})
})

describe('fromAtomicAma validation', () => {
	it('rejects non-integer and garbage-suffixed input instead of parseFloat-ing it', () => {
		for (const bad of [
			'abc',
			'1000000000garbage',
			'1e9',
			'0x3B9ACA00',
			'1,000,000,000',
			'1.5',
			'NaN'
		]) {
			expect(() => fromAtomicAma(bad)).toThrow('Invalid atomic amount')
		}
		expect(() => fromAtomicAma(1.5)).toThrow('must be an integer')
	})

	it('still converts plain integers', () => {
		expect(fromAtomicAma('1000000000')).toBe(1)
		expect(fromAtomicAma(0)).toBe(0)
	})
})

describe('encode duplicate map keys', () => {
	it('rejects keys with identical canonical bytes instead of emitting an undecodable map', () => {
		expect(() =>
			encode(
				new Map<unknown, unknown>([
					['a', 1n],
					[new Uint8Array([97]), 2n]
				]) as never
			)
		).toThrow('duplicate map key')
		expect(() =>
			encode(
				new Map<unknown, unknown>([
					[1, 'x'],
					[1n, 'y']
				]) as never
			)
		).toThrow('duplicate map key')
	})
})
