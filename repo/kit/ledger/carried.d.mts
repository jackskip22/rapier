// SPDX-License-Identifier: MIT
import type {LedgerEnvelope, AuthorshipEnvelope, Metadata} from '../ledger.mjs';
export interface DocumentParts { ledger?: LedgerEnvelope | null; authorship?: AuthorshipEnvelope | null; metadata?: Metadata; }
export interface ReadParts { text: string; ledger: LedgerEnvelope | null; authorship: AuthorshipEnvelope | null; }
export function writeDocument(text: string, parts?: DocumentParts): string;
export function documentTrailer(text: string, parts?: DocumentParts): string;
export function readDocument(source: string): ReadParts;
export function writeParts(text: string, parts?: DocumentParts): string;
export interface CarriedElement { id: string; type: string; textContent: string | null; tagName?: string; }
export function readParts(text: string, elements: Iterable<CarriedElement>): {ledger: LedgerEnvelope | null; authorship: AuthorshipEnvelope | null};
export function validateParts(text: string, parts?: DocumentParts): {ledger: LedgerEnvelope | null; authorship: AuthorshipEnvelope | null};
export function takeParts(html: string, text?: string | null): {html: string; ledger: LedgerEnvelope | null; authorship: AuthorshipEnvelope | null};
export function encodeCarried(text: string): string;
export function decodeCarried(text: string): string;
export interface ComparisonBase { text: string; sha256: string; revision: string; name: string; by: string; at: string; fonts?: string; }
export function readBase(value: ComparisonBase): ComparisonBase;
export function writeBase(text: string, value?: ComparisonBase | null): string;
export interface ComparisonBaseElement extends CarriedElement {
  getAttribute?: (name: string) => string | null;
  name?: string; sha256?: string; revision?: string; by?: string; at?: string; fonts?: string;
}
export function readBaseElements(elements: Iterable<ComparisonBaseElement>): ComparisonBase | null;
export function takeBase(html: string): {html: string; base: ComparisonBase | null};
