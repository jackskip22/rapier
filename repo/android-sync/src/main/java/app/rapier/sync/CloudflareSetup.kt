package app.rapier.sync

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest
import java.net.URI
import java.net.URLEncoder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

object CloudflareSetup {
    const val SERVICE = "cloudflare"
    const val BUCKET = "rapier-notes"
    const val SCRIPT = "rapier-sync"
    const val WORKER_VERSION = "5"
    const val MIN_WORKER_VERSION = 3
    const val SHARDED_WORKER_VERSION = 5
    const val R2_SCOPE = "workers-r2.write"
    const val R2_NOTICE = "Our guard keeps R2 inside its free tier as well as we can. We cannot promise you will never be charged. R2 is the one part of a Cloudflare account that can charge a card. Cloudflare spending limits cover Workers and Durable Objects only. R2 has budget alerts by email."
    val WORKER_SOURCE: String = "// SPDX-License-Identifier: AGPL-3.0-only\n// Own-account Sync on Workers Free. Named files remain whole at the HTTP seam; SQLite stores bounded chunks.\n// Chunks stage without a name; preconditions, publication, recovery and accounting commit atomically.\n// A Workers Free account holds 5 GB of Durable Object SQLite storage, at most 1 GB in one object. The 'sync' object keeps the\n// index and every precondition; file bytes live in shard objects chosen by chunk, so the account's storage is reachable.\nimport {DurableObject} from 'cloudflare:workers';\n\nconst LIMITS = Object.freeze({sourceBytes: 2 * 1024 * 1024, fileBytes: 16 * 1024 * 1024,\n\ttotalBytes: 4 * 1024 * 1024 * 1024, files: 10000});\nconst REMOVED = Object.freeze({days: 30, copies: 256, bytes: 64 * 1024 * 1024});\nconst CHUNK_BYTES = 256 * 1024;\n// The account's SQLite Durable Object storage on Workers Free is 5 GB. Everything this Worker keeps counts, the index rows too,\n// and chunk pages carry a little overhead.\nconst ACCOUNT_BYTES = 5_000_000_000, OVERHEAD = 1.03;\n// R2's free tier is 10 GB (decimal), a million Class A calls (PutObject) and ten million Class B calls (GetObject) a month.\n// The guard stops short of each, and a call is charged before it is sent, because a rejected call is billed the same.\nconst R2_FREE = Object.freeze({bytes: 10_000_000_000, classA: 1_000_000, classB: 10_000_000});\nconst R2_GUARD = Object.freeze({bytes: 9_500_000_000, classA: 900_000, classB: 9_000_000});\nconst r2BucketName = accountId => `rapier-sync-\${accountId.slice(0, 16)}`;\nconst utcMonth = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);\nconst SHARDS = 32, MAX_CHUNKS = Math.ceil(LIMITS.fileBytes / CHUNK_BYTES);\nconst CHANGE_ROWS = 16384;\nconst TRANSFERS = 8, TRANSFER_MS = 60_000, DATABASE_BYTES = 768 * 1024 * 1024;\nconst REMOVED_PREFIX = '.rapier/removed/';\nconst RECOVERY_DAYS = 30, COMPOSITE = 'r1.';\nconst ORIGIN = 'https://rapier.website';\nconst METHODS = ['GET', 'HEAD', 'PUT', 'DELETE'], DEVICE_METHODS = ['GET', 'POST', 'DELETE'], RECOVERY_METHODS = ['GET', 'POST'];\nconst ALLOWED_HEADERS = new Set(['authorization', 'content-type', 'if-match', 'if-none-match', 'x-rapier-workspace']);\nconst CORS = {'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Methods': [...new Set([...METHODS, ...DEVICE_METHODS])].join(', '),\n\t'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match, If-None-Match, X-Rapier-Workspace',\n\t'Access-Control-Expose-Headers': 'ETag, Content-Length, X-Rapier-Workspace, X-Rapier-Sequence, Retry-After', Vary: 'Origin'};\nconst ETAG = /^\"[^\"\\r\\n\\x00-\\x1f]{1,200}\"\$/;\nconst encode = new TextEncoder(), decode = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});\nconst fail = (code, status = 503, retryAfter = 0) => Object.assign(new Error(code), {code, status, ...(retryAfter ? {retryAfter} : {})});\nconst json = (value, status = 200, headers = {}) => Response.json(value,\n\t{status, headers: {'Cache-Control': 'no-store', ...headers}});\nconst nextUtcDaySeconds = (now = Date.now()) => String(Math.max(1, Math.ceil((Date.UTC(new Date(now).getUTCFullYear(),\n\tnew Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1) - now) / 1000)));\nconst dailyLimit = error => error?.code === 'daily_limit' ||\n\t/(?:daily|free[\\s-]*tier)[\\s\\S]*limit|limit[\\s\\S]*(?:daily|free[\\s-]*tier)/i.test(String(error?.message || ''));\nconst failure = error => String(error?.message || '').includes('SQLITE_FULL')\n\t? json({error: 'workspace_allowance_reached'}, 507)\n\t: dailyLimit(error) ? json({error: 'daily_allowance_reached'}, 429, {'Retry-After': nextUtcDaySeconds()})\n\t: json({error: error?.code || 'workspace_unavailable'}, error?.status || 503,\n\t\terror?.retryAfter ? {'Retry-After': String(error.retryAfter)} : ['workspace_busy', 'workspace_timeout'].includes(error?.code) ? {'Retry-After': '1'} : {});\nconst quote = etag => `\"\${etag}\"`;\n// A chunk is placed on a shard by a hash of its name, so a file spreads over the shards. Where it went is written down as a\n// location ('shard:<n>', later others), so a reader and a drop go where the chunk is, not where a rule says it should be.\nfunction shardOf(etag, ordinal) {\n\tlet hash = 2166136261;\n\tfor (const char of `\${etag}:\${ordinal}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;\n\treturn hash % SHARDS;\n}\nconst shardObject = (env, index) => env.SHARDS.getByName('shard-' + index);\n\nfunction pathParts(value, limit = 1024) {\n\tif (typeof value !== 'string' || !value.isWellFormed() || encode.encode(value).length > limit ||\n\t\t// A part is at most 255 UTF-8 bytes and a name Windows and phones can keep, as the page asks (notes/plain-store.mjs).\n\t\tvalue.split('/').some(part => !part || part === '.' || part === '..' || encode.encode(part).length > 255 || /[. ]\$/.test(part) ||\n\t\t\t/[<>:\"|?*\\\\\\x00-\\x1f\\x7f-\\x9f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]/.test(part))) {\n\t\tthrow fail('invalid_path', 400);\n\t}\n\treturn value.split('/');\n}\nfunction filePath(path) {\n\tconst retained = typeof path === 'string' && path.startsWith(REMOVED_PREFIX), parts = pathParts(path, retained ? 1152 : 1024);\n\tconst hidden = !retained && parts.length >= 4 && parts.at(-3) === '.rapier' && ['history', 'removed'].includes(parts.at(-2));\n\tconst settingsAsset = !hidden && parts.length >= (retained ? 6 : 3) && parts.at(-2) === '.rapier-settings' && /^[a-f0-9]{64}\$/.test(parts.at(-1));\n\tconst checkDots = hidden ? parts.slice(0, -3) : parts.slice(retained ? 1 : 0, settingsAsset ? -2 : -1);\n\tif (parts.length < 2 || (parts[0] === '.rapier' && (!retained || parts.length < 5)) ||\n\t\tcheckDots.some(part => part.startsWith('.')) ||\n\t\t(parts.at(-1).startsWith('.') && (hidden || settingsAsset || (!['.rapier-cards.json', '.rapier-sync'].includes(parts.at(-1)) &&\n\t\t\t!(parts.length === 2 && /^\\.rapier-[a-z0-9-]+\\.json\$/.test(parts.at(-1))))))) throw fail('invalid_path', 400);\n\tconst mediaLeaf = hidden && parts.at(-1).startsWith('media--');\n\treturn {path, retained, hidden, text: !mediaLeaf && !settingsAsset && /\\.(?:md|markdown|json)\$/i.test(path) && !['attachments', 'audio', '.rapier-settings'].includes(parts.at(-2))};\n}\nfunction listPrefix(prefix) {\n\tif (typeof prefix !== 'string' || !prefix.endsWith('/')) throw fail('invalid_path', 400);\n\tconst parts = pathParts(prefix.slice(0, -1));\n\tconst hidden = parts.length >= 2 && parts.at(-1) === '.rapier' ? parts.slice(0, -1)\n\t\t: parts.length >= 3 && parts.at(-2) === '.rapier' && ['history', 'removed'].includes(parts.at(-1)) ? parts.slice(0, -2) : null;\n\tconst settingsDir = !hidden && parts.length >= 2 && parts.at(-1) === '.rapier-settings' ? parts.slice(0, -1) : null;\n\tif ((parts[0] === '.rapier' && prefix !== REMOVED_PREFIX) || (hidden || settingsDir || parts.slice(prefix === REMOVED_PREFIX ? 1 : 0)).some(part => part.startsWith('.'))) throw fail('invalid_path', 400);\n\treturn prefix;\n}\nasync function boundedBody(input, limit) {\n\tconst length = input.headers.get('Content-Length');\n\tif (length !== null && (!/^\\d+\$/.test(length) || Number(length) > limit)) throw fail('body_too_large', 413);\n\tconst reader = input.body?.getReader(), chunks = [];\n\tlet total = 0;\n\ttry {\n\t\tif (reader) for (;;) {\n\t\t\tconst {done, value} = await reader.read();\n\t\t\tif (done) break;\n\t\t\tif (!(value instanceof Uint8Array) || total + value.length > limit) throw fail('body_too_large', 413);\n\t\t\tchunks.push(value); total += value.length;\n\t\t}\n\t\tif (length !== null && total !== Number(length)) throw fail('incomplete_body', 400);\n\t} catch (error) {\n\t\tawait reader?.cancel().catch(() => {});\n\t\tthrow error;\n\t} finally { reader?.releaseLock(); }\n\tconst bytes = new Uint8Array(total);\n\tlet offset = 0;\n\tfor (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }\n\treturn bytes;\n}\n\nconst workerVersion = env => typeof env?.RAPIER_SYNC_WORKER_VERSION === 'string' &&\n\t/^[1-9]\\d*\$/.test(env.RAPIER_SYNC_WORKER_VERSION) && Number(env.RAPIER_SYNC_WORKER_VERSION) >= 3\n\t? env.RAPIER_SYNC_WORKER_VERSION : null;\n\nfunction ownedSettings(settings, accountId, expectedVersion, expectR2 = false, expectEmail = false) {\n\tconst wantedCount = 4 + (expectR2 ? 1 : 0) + (expectEmail ? 1 : 0);\n\tif (!Array.isArray(settings?.bindings) || settings.bindings.length !== wantedCount) return false;\n\tif (settings.logpush === true || (Array.isArray(settings.tail_consumers) && settings.tail_consumers.length > 0) ||\n\t\tsettings.observability?.enabled === true || settings.observability?.logs?.enabled === true) return false;\n\tconst bindings = new Map();\n\tfor (const binding of settings.bindings) {\n\t\tif (typeof binding?.name !== 'string' || bindings.has(binding.name)) return false;\n\t\tbindings.set(binding.name, binding);\n\t}\n\tconst files = bindings.get('FILES'), shards = bindings.get('SHARDS'), account = bindings.get('RAPIER_ACCOUNT_ID'), version = bindings.get('RAPIER_SYNC_WORKER_VERSION');\n\tif (expectR2) {\n\t\tconst r2 = bindings.get('R2');\n\t\tif (!(r2?.type === 'r2_bucket' && r2.bucket_name === r2BucketName(accountId) &&\n\t\t\t(r2.jurisdiction == null || r2.jurisdiction === '' || r2.jurisdiction === 'default'))) return false;\n\t}\n\tif (expectEmail) {\n\t\tconst email = bindings.get('EMAIL');\n\t\tif (email?.type !== 'send_email') return false;\n\t}\n\tconst own = (binding, name) => binding?.type === 'durable_object_namespace' && binding.class_name === name &&\n\t\t(binding.script_name == null || binding.script_name === '' || binding.script_name === 'rapier-sync') &&\n\t\t(binding.environment == null || binding.environment === '') && (binding.dispatch_namespace == null || binding.dispatch_namespace === '');\n\treturn own(files, 'CloudflareSyncFiles') && own(shards, 'CloudflareSyncShard') &&\n\t\taccount?.type === 'plain_text' && account.text === accountId && version?.type === 'plain_text' && version.text === expectedVersion;\n}\n\n// Only a digest of the exact account/service/policy/namespace/bearer and expiry survive a request.\nconst verified = new Map(), inflight = new Map(), MAX_AUTH_CHECKS = 16;\n// Cloudflare's management API limits every request an account makes. After a 429 nothing asks it again until Retry-After has passed\n// (a minute and doubling to ten when it names none), so a limited account is waited out and the limit is not fed.\nlet limitedUntil = 0, limitStep = 0;\nasync function authorize(request, env) {\n\tconst account = env.RAPIER_ACCOUNT_ID, version = workerVersion(env), hasR2 = Boolean(env.R2), hasEmail = Boolean(env.EMAIL);\n\tif (typeof account !== 'string' || !/^[a-f0-9]{32}\$/.test(account) || !version) throw fail('worker_misconfigured');\n\tconst token = /^Bearer ([!-~]{1,16384})\$/i.exec(request.headers.get('Authorization') || '')?.[1];\n\tif (!token || request.headers.has('Cookie')) throw fail('sign_in_required', 401);\n\tconst authority = [account, 'rapier-sync', 'rapier-cloudflare-sync', version, hasR2 ? 'owned-enabled-write-r2-v1' : 'owned-enabled-write-v1', env.FILES.idFromName('sync').toString(), token];\n\tconst digest = await crypto.subtle.digest('SHA-256', encode.encode(JSON.stringify(authority)));\n\tconst key = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');\n\tconst now = Date.now();\n\tfor (const [hash, expiry] of verified) if (expiry <= now) verified.delete(hash);\n\tif (verified.has(key)) return;\n\tif (limitedUntil > now) throw fail('auth_check_unavailable', 503, Math.ceil((limitedUntil - now) / 1000));\n\tif (inflight.has(key)) return await inflight.get(key);\n\tif (inflight.size >= MAX_AUTH_CHECKS) throw fail('workspace_busy', 503);\n\tconst check = (async () => {\n\t\tconst abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 8000);\n\t\ttry {\n\t\t\tconst api = async (method, suffix) => {\n\t\t\t\tconst response = await fetch(`https://api.cloudflare.com/client/v4/accounts/\${account}/workers/scripts/rapier-sync/\${suffix}`, {\n\t\t\t\t\tmethod, headers: {Authorization: `Bearer \${token}`, 'Content-Type': 'application/json'},\n\t\t\t\t\t...(method === 'POST' ? {body: '{\"enabled\":true}'} : {}), redirect: 'manual', signal: abort.signal,\n\t\t\t\t});\n\t\t\t\tif (response.status === 429) {\n\t\t\t\t\tconst named = Number(response.headers.get('Retry-After'));\n\t\t\t\t\tlimitStep = Math.min(limitStep ? limitStep * 2 : 60, 600);\n\t\t\t\t\tconst seconds = Number.isFinite(named) && named > 0 ? Math.min(Math.ceil(named), 3600) : limitStep;\n\t\t\t\t\tlimitedUntil = Date.now() + seconds * 1000;\n\t\t\t\t\tawait response.body?.cancel();\n\t\t\t\t\tthrow fail('auth_check_unavailable', 503, seconds);\n\t\t\t\t}\n\t\t\t\tif (response.status !== 200) {\n\t\t\t\t\tawait response.body?.cancel();\n\t\t\t\t\tthrow fail(response.status === 401 ? 'sign_in_required' : [403, 404].includes(response.status)\n\t\t\t\t\t\t? 'account_forbidden' : 'auth_check_unavailable', response.status === 401 ? 401 : [403, 404].includes(response.status) ? 403 : 503);\n\t\t\t\t}\n\t\t\t\tconst answer = JSON.parse(decode.decode(await boundedBody(response, 64 * 1024)));\n\t\t\t\tif (answer?.success !== true) throw fail('auth_check_unavailable');\n\t\t\t\treturn answer.result;\n\t\t\t};\n\t\t\tif (!ownedSettings(await api('GET', 'settings'), account, version, hasR2, hasEmail)) throw fail('worker_not_owned', 403);\n\t\t\tif ((await api('GET', 'subdomain'))?.enabled !== true) throw fail('sync_route_disabled', 403);\n\t\t\t// A write-permission proof, not read-only introspection. Management APIs offer no atomic GET/POST condition:\n\t\t\t// an external disable between this GET and POST can still race. Never use an account-read as write authority.\n\t\t\t// https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/subdomain/methods/create/\n\t\t\tif ((await api('POST', 'subdomain'))?.enabled !== true) throw fail('auth_check_unavailable');\n\t\t} catch (error) {\n\t\t\tthrow error.status === 401 || error.status === 403 || error.retryAfter ? error : fail('auth_check_unavailable');\n\t\t} finally { clearTimeout(timeout); }\n\t\tlimitStep = 0;\n\t\tconst doneAt = Date.now();\n\t\twhile (verified.size >= 64) verified.delete(verified.keys().next().value);\n\t\tverified.set(key, doneAt + 30_000);\n\t})();\n\tinflight.set(key, check);\n\ttry { await check; } finally { inflight.delete(key); }\n}\n\n// One shard: bounded chunk bytes keyed by file and ordinal. It answers only the Worker's own binding.\nexport class CloudflareSyncShard extends DurableObject {\n\tconstructor(ctx, env) {\n\t\tsuper(ctx, env);\n\t\tthis.sql = ctx.storage.sql;\n\t\tthis.sql.exec(`CREATE TABLE IF NOT EXISTS chunks(etag TEXT NOT NULL, ordinal INTEGER NOT NULL, body BLOB NOT NULL,\n\t\t\tPRIMARY KEY(etag, ordinal)) WITHOUT ROWID`);\n\t}\n\tput(etag, ordinal, body) {\n\t\tif (typeof etag !== 'string' || !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= MAX_CHUNKS ||\n\t\t\t!(body instanceof Uint8Array) || body.byteLength > CHUNK_BYTES) throw fail('invalid_chunk', 400);\n\t\tif (this.sql.databaseSize + body.byteLength > DATABASE_BYTES) throw fail('workspace_allowance_reached', 507);\n\t\tthis.sql.exec('INSERT OR REPLACE INTO chunks VALUES(?,?,?)', etag, ordinal, body);\n\t}\n\tget(etag, ordinal) {\n\t\tconst row = this.sql.exec('SELECT body FROM chunks WHERE etag=? AND ordinal=?', etag, ordinal).toArray()[0];\n\t\treturn row ? row.body : null;\n\t}\n\tdrop(etag) { this.sql.exec('DELETE FROM chunks WHERE etag=?', etag); }\n\t// Point-in-time recovery of this one object, asked for by the 'sync' object so that all of them go back to the same instant.\n\tbookmarkAt(at) {\n\t\tconst storage = this.ctx.storage;\n\t\tif (typeof storage?.getBookmarkForTime !== 'function' || typeof storage?.getCurrentBookmark !== 'function') throw fail('recovery_unavailable', 501);\n\t\treturn at === null ? storage.getCurrentBookmark() : storage.getBookmarkForTime(at);\n\t}\n\trestoreTo(target) {\n\t\tif (typeof target !== 'string' || !/^[!-~]{1,256}\$/.test(target) || typeof this.ctx.storage?.onNextSessionRestoreBookmark !== 'function') throw fail('recovery_unavailable', 501);\n\t\treturn this.ctx.storage.onNextSessionRestoreBookmark(target);\n\t}\n\trestartSoon() {\n\t\tif (typeof this.ctx.abort !== 'function') return;\n\t\tthis.ctx.waitUntil(new Promise(resolve => setTimeout(() => { try { this.ctx.abort(); } finally { resolve(); } }, 0)));\n\t}\n}\n\nconst DEVICE_KEY = /^rpk_[A-Za-z0-9_-]{43}\$/, DEVICE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\$/, MAX_DEVICES = 128;\nconst INTERNAL_AUTH_MODE = 'X-Rapier-Auth-Mode', INTERNAL_DEVICE_AUTH = 'X-Rapier-Device-Auth';\nconst isDeviceToken = token => typeof token === 'string' && DEVICE_KEY.test(token);\nfunction bearerToken(request) {\n\tconst token = /^Bearer ([!-~]{1,16384})\$/i.exec(request.headers.get('Authorization') || '')?.[1];\n\tif (!token || request.headers.has('Cookie')) throw fail('sign_in_required', 401);\n\treturn token;\n}\nasync function sha256Hex(text) {\n\tconst digest = await crypto.subtle.digest('SHA-256', encode.encode(text));\n\treturn Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');\n}\nfunction base64Url(bytes) {\n\tlet binary = '';\n\tfor (const b of bytes) binary += String.fromCharCode(b);\n\treturn btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+\$/, '');\n}\nfunction cleanDeviceName(raw) {\n\tif (raw === undefined || raw === null) return 'device';\n\tif (typeof raw !== 'string' || !raw.isWellFormed()) throw fail('invalid_device', 400);\n\tconst cleaned = raw.replace(/[\\x00-\\x1f\\x7f-\\x9f]+/g, ' ').trim().slice(0, 64);\n\treturn cleaned || 'device';\n}\nasync function authenticateRequest(request, env) {\n\tconst token = bearerToken(request);\n\tif (isDeviceToken(token)) {\n\t\tconst account = env.RAPIER_ACCOUNT_ID, version = workerVersion(env);\n\t\tif (typeof account !== 'string' || !/^[a-f0-9]{32}\$/.test(account) || !version) throw fail('worker_misconfigured');\n\t\treturn {kind: 'device', token};\n\t}\n\tawait authorize(request, env);\n\treturn {kind: 'oauth'};\n}\nfunction forwardAuthorized(request, env, auth) {\n\tconst headers = new Headers(request.headers);\n\theaders.delete('Authorization');\n\theaders.delete(INTERNAL_AUTH_MODE);\n\theaders.delete(INTERNAL_DEVICE_AUTH);\n\theaders.set(INTERNAL_AUTH_MODE, auth.kind);\n\tif (auth.kind === 'device') headers.set(INTERNAL_DEVICE_AUTH, auth.token);\n\treturn env.FILES.getByName('sync').fetch(new Request(request, {headers}));\n}\n\nexport class CloudflareSyncFiles extends DurableObject {\n\tconstructor(ctx, env) {\n\t\tsuper(ctx, env);\n\t\tthis.sql = ctx.storage.sql;\n\t\tthis.transfers = 0;\n\t\tthis.uploads = new Set();\n\t\tthis.pins = new Map();\n\t\tthis.sql.exec(`\n\t\t\tCREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, etag TEXT UNIQUE NOT NULL,\n\t\t\t\tbytes INTEGER NOT NULL, type TEXT NOT NULL, removed_at INTEGER, sharded INTEGER NOT NULL DEFAULT 0);\n\t\t\tCREATE INDEX IF NOT EXISTS files_removed ON files(removed_at,path);\n\t\t\tCREATE TABLE IF NOT EXISTS chunks(etag TEXT NOT NULL, ordinal INTEGER NOT NULL, body BLOB NOT NULL,\n\t\t\t\tPRIMARY KEY(etag, ordinal)) WITHOUT ROWID;\n\t\t\tCREATE TABLE IF NOT EXISTS uploads(etag TEXT PRIMARY KEY);\n\t\t\tCREATE TABLE IF NOT EXISTS parts(etag TEXT NOT NULL, ordinal INTEGER NOT NULL, location TEXT NOT NULL, bytes INTEGER NOT NULL,\n\t\t\t\tPRIMARY KEY(etag, ordinal)) WITHOUT ROWID;\n\t\t\tCREATE TABLE IF NOT EXISTS drops(etag TEXT PRIMARY KEY);\n\t\t\tCREATE TABLE IF NOT EXISTS r2_holds(etag TEXT PRIMARY KEY, after INTEGER NOT NULL);\n\t\t\tCREATE TABLE IF NOT EXISTS r2_state(id INTEGER PRIMARY KEY CHECK(id=1), month TEXT NOT NULL, class_a INTEGER NOT NULL,\n\t\t\t\tclass_b INTEGER NOT NULL, stored INTEGER NOT NULL, live INTEGER NOT NULL, trash INTEGER NOT NULL);\n\t\t\tINSERT OR IGNORE INTO r2_state(id,month,class_a,class_b,stored,live,trash) VALUES(1,'',0,0,0,0,0);\n\t\t\tCREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY, path TEXT NOT NULL, bytes INTEGER, etag TEXT);\n\t\t\tCREATE TABLE IF NOT EXISTS totals(id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL,\n\t\t\t\tfiles INTEGER NOT NULL, trash_bytes INTEGER NOT NULL, trash_files INTEGER NOT NULL, revision INTEGER NOT NULL);\n\t\t\tCREATE TABLE IF NOT EXISTS workspace_identity(id INTEGER PRIMARY KEY CHECK(id=1), uuid TEXT NOT NULL);\n\t\t\tCREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, key_hash TEXT UNIQUE NOT NULL,\n\t\t\t\tname TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);\n\t\t\tCREATE TABLE IF NOT EXISTS signature_links(id TEXT PRIMARY KEY, sender_hash TEXT NOT NULL,\n\t\t\t\tdoc_etag TEXT NOT NULL, doc_bytes INTEGER NOT NULL, sig_etag TEXT, sig_bytes INTEGER,\n\t\t\t\texpires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, signed_at INTEGER,\n\t\t\t\tnotify_email TEXT, email_from TEXT, email_status TEXT);\n\t\t\tINSERT OR IGNORE INTO totals VALUES(1,0,0,0,0,0);\n\t\t`);\n\t\t// The free-tier limit is on until the person turns it off. It is a column so an older table gains it with the limit on.\n\t\ttry { this.sql.exec('ALTER TABLE r2_state ADD COLUMN guard_on INTEGER NOT NULL DEFAULT 1'); }\n\t\tcatch (error) { if (!/duplicate column/i.test(String(error?.message))) throw error; }\n\t\t// A Worker from before shards keeps its files in this object: they stay readable where they are.\n\t\ttry { this.sql.exec('ALTER TABLE files ADD COLUMN sharded INTEGER NOT NULL DEFAULT 0'); }\n\t\tcatch (error) { if (!/duplicate column/i.test(String(error?.message))) throw error; }\n\t\tthis.sql.exec('INSERT OR IGNORE INTO workspace_identity VALUES(1,?)', crypto.randomUUID());\n\t\t// A new instance has no live transfers. A cut upload never became a named file.\n\t\tthis.sweepUploads();\n\t\tthis.ctx.waitUntil(this.settleDrops());\n\t}\n\tworkspaceId() { return this.sql.exec('SELECT uuid FROM workspace_identity WHERE id=1').one().uuid; }\n\tstate() { return this.sql.exec('SELECT bytes,files,trash_bytes,trash_files,revision FROM totals WHERE id=1').one(); }\n\tlookup(path) { return this.sql.exec('SELECT * FROM files WHERE path=?', path).toArray()[0]; }\n\tadmit() {\n\t\tif (this.transfers >= TRANSFERS) throw fail('workspace_busy');\n\t\tthis.transfers++;\n\t\tconst abort = new AbortController(), timer = setTimeout(() => abort.abort(fail('workspace_timeout')), TRANSFER_MS);\n\t\tlet released = false;\n\t\treturn {signal: abort.signal, release: () => {\n\t\t\tif (!released) { released = true; clearTimeout(timer); this.transfers--; }\n\t\t}};\n\t}\n\tunpinned(etag) { if (this.pins.has(etag)) throw fail('workspace_busy'); }\n\t// A cut or failed upload leaves staged chunks in the shards: the locations written at staging say where, and they are queued to drop.\n\tdropUpload(etag) {\n\t\tthis.sql.exec('DELETE FROM chunks WHERE etag=?', etag);\n\t\tthis.sql.exec('DELETE FROM uploads WHERE etag=?', etag);\n\t\tthis.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', etag);\n\t}\n\t// The bytes of a file that is replaced or removed leave their locations only after the index no longer names them, and\n\t// never while a read that started on them is still streaming. A drop that cannot run stays queued: the next start, upload,\n\t// removal or finished read tries it again.\n\tretire(file) {\n\t\tif (file.sharded) {\n\t\t\tthis.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', file.etag);\n\t\t\t// A restore can bring this file back for 30 days. Its shard bytes come back with the shards, but R2 cannot restore, so its R2 objects stay.\n\t\t\tif (this.env.R2 && this.r2Bytes(file.etag) > 0) this.sql.exec('INSERT OR IGNORE INTO r2_holds VALUES(?,?)', file.etag, Date.now() + RECOVERY_DAYS * 86_400_000);\n\t\t} else this.sql.exec('DELETE FROM chunks WHERE etag=?', file.etag);\n\t}\n\tplace(location) {\n\t\tconst match = /^shard:(\\d+)\$/.exec(location);\n\t\tif (!match || Number(match[1]) >= SHARDS) throw fail('workspace_unavailable', 503);\n\t\treturn shardObject(this.env, Number(match[1]));\n\t}\n\t// R2 keeps its counts per UTC month. Bytes stored count until the object is deleted.\n\tr2Month(now = Date.now()) {\n\t\tconst month = utcMonth(now), row = this.sql.exec('SELECT month,class_a,class_b,stored,live,trash,guard_on FROM r2_state WHERE id=1').one();\n\t\tif (row.month === month) return row;\n\t\tthis.sql.exec('UPDATE r2_state SET month=?,class_a=0,class_b=0 WHERE id=1', month);\n\t\treturn {...row, month, class_a: 0, class_b: 0};\n\t}\n\tr2Key(etag, ordinal) { return `chunks/\${etag}/\${ordinal}`; }\n\tr2Bytes(etag) { return this.sql.exec(\"SELECT coalesce(sum(bytes),0) AS n FROM parts WHERE etag=? AND location='r2'\", etag).one().n; }\n\tsettleDrops() {\n\t\tif (this.settling) return this.settling;\n\t\tconst run = (async () => {\n\t\t\ttry {\n\t\t\t\tfor (const {etag} of this.sql.exec('SELECT etag FROM drops LIMIT 16').toArray()) {\n\t\t\t\t\tif (this.pins.has(etag)) continue;\n\t\t\t\t\tconst rows = this.sql.exec('SELECT ordinal,location,bytes FROM parts WHERE etag=?', etag).toArray();\n\t\t\t\t\tconst where = new Set(rows.map(row => row.location).filter(location => location !== 'r2'));\n\t\t\t\t\tawait Promise.all([...where].map(location => this.place(location).drop(etag)));\n\t\t\t\t\tif (this.pins.has(etag)) continue;\n\t\t\t\t\t// The shards are done with this file. Its R2 objects wait out their hold, if they have one.\n\t\t\t\t\tconst held = this.sql.exec('SELECT 1 AS held FROM r2_holds WHERE etag=?', etag).toArray().length > 0;\n\t\t\t\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\t\t\t\tthis.sql.exec(\"DELETE FROM parts WHERE etag=? AND location != 'r2'\", etag);\n\t\t\t\t\t\tif (!held) return;\n\t\t\t\t\t\tthis.sql.exec('DELETE FROM drops WHERE etag=?', etag);\n\t\t\t\t\t});\n\t\t\t\t\tif (!held) await this.dropR2Objects(etag);\n\t\t\t\t}\n\t\t\t\tawait this.settleHolds();\n\t\t\t} catch { /* the rows stay queued */ }\n\t\t})();\n\t\t// The marker is cleared after it is set, even when there was nothing to wait for.\n\t\tthis.settling = run.finally(() => { this.settling = null; });\n\t\treturn this.settling;\n\t}\n\t// Deletes a file's R2 objects (deletes are free), gives their bytes back, and ends the queue row.\n\tasync dropR2Objects(etag) {\n\t\tconst objects = this.sql.exec(\"SELECT ordinal,bytes FROM parts WHERE etag=? AND location='r2'\", etag).toArray();\n\t\tif (objects.length) {\n\t\t\tif (!this.env.R2) throw fail('workspace_unavailable', 503);\n\t\t\tawait this.env.R2.delete(objects.map(row => this.r2Key(etag, row.ordinal)));\n\t\t}\n\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\tthis.sql.exec('DELETE FROM parts WHERE etag=?', etag);\n\t\t\tthis.sql.exec('DELETE FROM drops WHERE etag=?', etag);\n\t\t\tthis.sql.exec('DELETE FROM r2_holds WHERE etag=?', etag);\n\t\t\tconst freed = objects.reduce((sum, row) => sum + row.bytes, 0);\n\t\t\tif (freed) this.sql.exec('UPDATE r2_state SET stored=max(0,stored-?) WHERE id=1', freed);\n\t\t});\n\t}\n\tasync settleHolds() {\n\t\tfor (const {etag} of this.sql.exec('SELECT etag FROM r2_holds WHERE after<=? LIMIT 16', Date.now()).toArray()) await this.dropR2Objects(etag);\n\t}\n\t// The location is written before the bytes go there, so a cut upload always leaves a record of where its chunks may be.\n\t// A chunk goes to R2 only when the Durable Object allowance has no room, and R2's guard is charged in the same step that\n\t// records it, before the call is sent.\n\tasync stage(etag, ordinal, value, doRoom = true) {\n\t\tif (!doRoom) {\n\t\t\tif (!this.env.R2) throw fail('workspace_allowance_reached', 507);\n\t\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\t\tconst guard = this.r2Month();\n\t\t\t\tif (guard.guard_on && (guard.stored + value.byteLength > R2_GUARD.bytes || guard.class_a + 1 > R2_GUARD.classA)) throw fail('r2_free_limit_reached', 507);\n\t\t\t\tthis.sql.exec('UPDATE r2_state SET class_a=class_a+1,stored=stored+? WHERE id=1', value.byteLength);\n\t\t\t\tthis.sql.exec(\"INSERT INTO parts VALUES(?,?,'r2',?)\", etag, ordinal, value.byteLength);\n\t\t\t});\n\t\t\tawait this.ctx.storage.sync();\n\t\t\ttry { await this.env.R2.put(this.r2Key(etag, ordinal), value); } catch { throw fail('workspace_unavailable', 503); }\n\t\t\treturn 'r2';\n\t\t}\n\t\tconst location = 'shard:' + shardOf(etag, ordinal);\n\t\tthis.sql.exec('INSERT INTO parts VALUES(?,?,?,?)', etag, ordinal, location, value.byteLength);\n\t\ttry { await this.place(location).put(etag, ordinal, value); }\n\t\tcatch (error) {\n\t\t\tthrow /workspace_allowance_reached/.test(String(error?.message)) ? fail('workspace_allowance_reached', 507) : fail('workspace_unavailable', 503);\n\t\t}\n\t\treturn 'shard';\n\t}\n\tasync fetchChunk(location, etag, ordinal) {\n\t\tlet body;\n\t\ttry {\n\t\t\tif (location === 'r2') body = await (await this.env.R2.get(this.r2Key(etag, ordinal)))?.arrayBuffer();\n\t\t\telse body = await this.place(location).get(etag, ordinal);\n\t\t} catch { throw fail('workspace_unavailable', 503); }\n\t\tif (!(body instanceof ArrayBuffer)) throw fail('incomplete_file');\n\t\treturn body;\n\t}\n\t// The one setting the person owns: whether the free-tier limit holds. Nothing else about storage can be changed from outside.\n\tasync configureStorage(request) {\n\t\tlet body;\n\t\ttry { body = JSON.parse(decode.decode(await boundedBody(request, 1024))); }\n\t\tcatch (error) { throw error?.status === 413 ? error : fail('invalid_body', 400); }\n\t\tif (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body.guardOn !== 'boolean') throw fail('invalid_body', 400);\n\t\tthis.ctx.storage.transactionSync(() => { this.r2Month(); this.sql.exec('UPDATE r2_state SET guard_on=? WHERE id=1', body.guardOn ? 1 : 0); });\n\t\tawait this.ctx.storage.sync();\n\t\treturn json(this.storageStatus());\n\t}\n\tstorageStatus() {\n\t\tconst state = this.state(), guard = this.ctx.storage.transactionSync(() => this.r2Month());\n\t\treturn {doUsedBytes: Math.max(0, state.bytes + state.trash_bytes - guard.live - guard.trash), doLimitBytes: LIMITS.totalBytes, files: state.files,\n\t\t\tr2Enabled: Boolean(this.env.R2), r2GuardOn: guard.guard_on === 1, r2FreeBytes: R2_FREE.bytes, r2GuardBytes: R2_GUARD.bytes, r2UsedBytes: guard.stored,\n\t\t\tr2Month: guard.month, r2ClassA: guard.class_a, r2GuardClassA: R2_GUARD.classA, r2FreeClassA: R2_FREE.classA,\n\t\t\tr2ClassB: guard.class_b, r2GuardClassB: R2_GUARD.classB, r2FreeClassB: R2_FREE.classB};\n\t}\n\tsweepUploads() {\n\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\tfor (const {etag} of this.sql.exec('SELECT etag FROM uploads').toArray()) {\n\t\t\t\tif (!this.uploads.has(etag)) this.dropUpload(etag);\n\t\t\t}\n\t\t});\n\t}\n\tchange(path, bytes, etag, seq) {\n\t\tthis.sql.exec('INSERT INTO changes VALUES(?,?,?,?)', seq, path, bytes, etag);\n\t\tthis.sql.exec('DELETE FROM changes WHERE seq<=?', seq - CHANGE_ROWS);\n\t}\n\tchanges(url, prefix, state) {\n\t\tconst value = url.searchParams.get('since'), since = Number(value);\n\t\tif (prefix === REMOVED_PREFIX || !/^(0|[1-9]\\d*)\$/.test(value || '') ||\n\t\t\t!Number.isSafeInteger(since) || since > state.revision) throw fail('invalid_sequence', 400);\n\t\tlet after = since;\n\t\tif (url.searchParams.has('cursor')) {\n\t\t\tlet cursor;\n\t\t\ttry { cursor = JSON.parse(url.searchParams.get('cursor')); } catch { throw fail('invalid_cursor', 400); }\n\t\t\tif (!Array.isArray(cursor) || cursor.length !== 5 || cursor[0] !== 'changes' || cursor[1] !== prefix ||\n\t\t\t\tcursor[2] !== since || !Number.isSafeInteger(cursor[3]) || cursor[3] <= since ||\n\t\t\t\t!Number.isSafeInteger(cursor[4]) || cursor[3] > cursor[4]) throw fail('invalid_cursor', 400);\n\t\t\tif (cursor[4] !== state.revision) throw fail('workspace_changed', 409);\n\t\t\tafter = cursor[3];\n\t\t}\n\t\tconst headers = {'Cache-Control': 'no-store', 'X-Rapier-Sequence': String(state.revision)};\n\t\tif (since === state.revision) return new Response(null, {status: 204, headers});\n\t\tconst oldest = this.sql.exec('SELECT seq FROM changes ORDER BY seq LIMIT 1').toArray()[0];\n\t\tif (since < (oldest ? oldest.seq - 1 : state.revision)) throw fail('sequence_expired', 410);\n\t\tconst rows = this.sql.exec('SELECT seq,path,bytes,etag FROM changes WHERE seq>? AND path>=? AND path<? ORDER BY seq LIMIT 1001',\n\t\t\tafter, prefix, prefix.slice(0, -1) + '0').toArray();\n\t\tif (!rows.length) return new Response(null, {status: 204, headers});\n\t\tconst complete = rows.length <= 1000;\n\t\tif (!complete) rows.pop();\n\t\tconst files = rows.map(({path, bytes, etag}) => etag === null ? {path, deleted: true} : {path, bytes, etag});\n\t\treturn json({files, complete, seq: state.revision,\n\t\t\t...(!complete ? {cursor: JSON.stringify(['changes', prefix, since, rows.at(-1).seq, state.revision])} : {})}, 200, headers);\n\t}\n\tlist(url) {\n\t\tthis.ctx.waitUntil(this.settleDrops());\n\t\tconst prefix = listPrefix(url.searchParams.get('prefix') || 'notes/'), state = this.state();\n\t\tif (url.searchParams.has('since')) return this.changes(url, prefix, state);\n\t\tlet after = '';\n\t\tif (url.searchParams.has('cursor')) {\n\t\t\tlet cursor;\n\t\t\ttry { cursor = JSON.parse(url.searchParams.get('cursor')); } catch { throw fail('invalid_cursor', 400); }\n\t\t\tif (!Array.isArray(cursor) || cursor.length !== 3 || cursor[0] !== prefix ||\n\t\t\t\ttypeof cursor[1] !== 'string' || !cursor[1].startsWith(prefix) || !Number.isSafeInteger(cursor[2])) throw fail('invalid_cursor', 400);\n\t\t\tfilePath(cursor[1]);\n\t\t\tif (cursor[2] !== state.revision) throw fail('workspace_changed', 409);\n\t\t\tafter = cursor[1];\n\t\t}\n\t\tconst files = this.sql.exec('SELECT path,bytes,etag FROM files WHERE path>=? AND path<? AND path>? ORDER BY path LIMIT 1001',\n\t\t\tprefix, prefix.slice(0, -1) + '0', after).toArray();\n\t\tconst complete = files.length <= 1000;\n\t\tif (!complete) files.pop();\n\t\treturn json({files, complete, seq: state.revision, ...(!complete ? {cursor: JSON.stringify([prefix, files.at(-1).path, state.revision])} : {}),\n\t\t\tallowance: LIMITS, used: {bytes: state.bytes, files: state.files}, removed: REMOVED}, 200, {'X-Rapier-Sequence': String(state.revision)});\n\t}\n\tread(request, info) {\n\t\tconst row = this.lookup(info.path);\n\t\tif (!row) return json({error: 'missing'}, 404);\n\t\tif (request.headers.has('If-Match') && request.headers.get('If-Match') !== quote(row.etag)) throw fail('file_changed', 412);\n\t\tconst headers = {'ETag': quote(row.etag), 'Content-Length': String(row.bytes), 'Content-Type': row.type,\n\t\t\t'Cache-Control': 'no-store', 'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff'};\n\t\tif (request.method === 'HEAD') return new Response(null, {headers});\n\t\tconst transfer = this.admit();\n\t\tthis.pins.set(row.etag, (this.pins.get(row.etag) || 0) + 1);\n\t\tlet released = false, ordinal = 0, size = 0;\n\t\tconst release = () => {\n\t\t\tif (released) return;\n\t\t\treleased = true;\n\t\t\tconst count = this.pins.get(row.etag) - 1;\n\t\t\tif (count) this.pins.set(row.etag, count); else { this.pins.delete(row.etag); this.ctx.waitUntil(this.settleDrops()); }\n\t\t\ttransfer.release();\n\t\t};\n\t\ttry {\n\t\t\t// Inspect only metadata before returning headers. Each awaited write obtains one chunk.\n\t\t\tlet parts = null;\n\t\t\tif (row.sharded) {\n\t\t\t\tparts = this.sql.exec('SELECT ordinal,location,bytes FROM parts WHERE etag=? ORDER BY ordinal', row.etag).toArray();\n\t\t\t\tconst count = Math.ceil(row.bytes / CHUNK_BYTES);\n\t\t\t\tif (parts.length !== count || parts.some((part, index) => part.ordinal !== index || part.bytes > CHUNK_BYTES) ||\n\t\t\t\t\tparts.reduce((sum, part) => sum + part.bytes, 0) !== row.bytes) throw fail('incomplete_file');\n\t\t\t\tconst reads = parts.filter(part => part.location === 'r2').length;\n\t\t\t\tif (reads) {\n\t\t\t\t\tif (!this.env.R2) throw fail('workspace_unavailable', 503);\n\t\t\t\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\t\t\t\tconst guard = this.r2Month();\n\t\t\t\t\t\tif (guard.guard_on && guard.class_b + reads > R2_GUARD.classB) throw fail('r2_free_limit_reached', 507);\n\t\t\t\t\t\tthis.sql.exec('UPDATE r2_state SET class_b=class_b+? WHERE id=1', reads);\n\t\t\t\t\t});\n\t\t\t\t}\n\t\t\t} else {\n\t\t\t\tconst shape = this.sql.exec('SELECT count(*) AS n,coalesce(sum(length(body)),0) AS bytes,coalesce(max(length(body)),0) AS largest,min(ordinal) AS first,max(ordinal) AS last FROM chunks WHERE etag=?', row.etag).one();\n\t\t\t\tconst count = Math.ceil(row.bytes / CHUNK_BYTES);\n\t\t\t\tif (shape.n !== count || shape.bytes !== row.bytes || shape.largest > CHUNK_BYTES || (count && (shape.first !== 0 || shape.last !== count - 1))) throw fail('incomplete_file');\n\t\t\t}\n\t\t\t// Native framing keeps Content-Length exact and makes a short stream an error.\n\t\t\tconst fixed = new FixedLengthStream(row.bytes), writer = fixed.writable.getWriter();\n\t\t\twriter.closed.catch(() => {});\n\t\t\tconst stop = () => {\n\t\t\t\twriter.abort(transfer.signal.reason).catch(() => {});\n\t\t\t\t// The signal is already aborted; the loop can perform no further SQL read.\n\t\t\t\trelease();\n\t\t\t};\n\t\t\ttransfer.signal.addEventListener('abort', stop, {once: true});\n\t\t\tthis.ctx.waitUntil((async () => {\n\t\t\t\ttry {\n\t\t\t\t\twhile (size < row.bytes) {\n\t\t\t\t\t\ttransfer.signal.throwIfAborted();\n\t\t\t\t\t\tconst chunk = row.sharded ? await this.fetchChunk(parts[ordinal].location, row.etag, ordinal++)\n\t\t\t\t\t\t\t: this.sql.exec('SELECT body FROM chunks WHERE etag=? AND ordinal=?', row.etag, ordinal++).one().body;\n\t\t\t\t\t\tif (!(chunk instanceof ArrayBuffer) || chunk.byteLength !== Math.min(CHUNK_BYTES, row.bytes - size)) throw fail('incomplete_file');\n\t\t\t\t\t\tsize += chunk.byteLength;\n\t\t\t\t\t\tawait writer.write(new Uint8Array(chunk));\n\t\t\t\t\t}\n\t\t\t\t\ttransfer.signal.throwIfAborted();\n\t\t\t\t\tawait writer.close();\n\t\t\t\t} catch (error) { writer.abort(error).catch(() => {}); }\n\t\t\t\tfinally { transfer.signal.removeEventListener('abort', stop); writer.releaseLock(); release(); }\n\t\t\t})());\n\t\t\treturn new Response(fixed.readable, {headers});\n\t\t} catch (error) { release(); throw error; }\n\t}\n\tasync put(request, info) {\n\t\tconst create = request.headers.get('If-None-Match') === '*', match = request.headers.get('If-Match');\n\t\tif ((create && match !== null) || (!create && (!ETAG.test(match || '') || request.headers.has('If-None-Match')))) throw fail('precondition_required', 428);\n\t\tconst limit = info.text ? LIMITS.sourceBytes : LIMITS.fileBytes, length = request.headers.get('Content-Length');\n\t\tif (length !== null && (!/^\\d+\$/.test(length) || Number(length) > limit)) throw fail('body_too_large', 413);\n\t\tconst initial = this.lookup(info.path);\n\t\tif (create ? !!initial : !initial || quote(initial.etag) !== match) throw fail('file_changed', 412);\n\t\tif (initial && !initial.sharded) this.unpinned(initial.etag);\n\t\tconst priorState = this.state(), maxRoom = LIMITS.totalBytes - priorState.bytes + (initial?.bytes || 0);\n\t\tif ((!initial && priorState.files >= LIMITS.files) || (length !== null && Number(length) > maxRoom)) throw fail('workspace_allowance_reached', 507);\n\t\tconst transfer = this.admit();\n\t\tconst etag = crypto.randomUUID(), type = info.text && /\\.(md|markdown)\$/i.test(info.path) ? 'text/markdown; charset=utf-8'\n\t\t\t: info.text && /\\.json\$/i.test(info.path) ? 'application/json; charset=utf-8' : 'application/octet-stream';\n\t\tlet reader, total = 0, ordinal = 0, published = false, r2Staged = 0;\n\t\tconst text = info.text ? new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}) : null;\n\t\ttry {\n\t\t\t// Failed cleanup blocks admission; inactive stages cannot accumulate between attempts.\n\t\t\tthis.sweepUploads();\n\t\t\tthis.uploads.add(etag);\n\t\t\tthis.sql.exec('INSERT INTO uploads VALUES(?)', etag);\n\t\t\treader = request.body?.getReader({mode: 'byob'});\n\t\t\ttransfer.signal.addEventListener('abort', () => { reader?.cancel().catch(() => {}); }, {once: true});\n\t\t\tif (reader) for (;;) {\n\t\t\t\tconst {done, value} = await reader.readAtLeast(CHUNK_BYTES, new Uint8Array(CHUNK_BYTES));\n\t\t\t\ttransfer.signal.throwIfAborted();\n\t\t\t\tif (value?.byteLength) {\n\t\t\t\t\tif (total + value.byteLength > limit) throw fail('body_too_large', 413);\n\t\t\t\t\tif (text) try { text.decode(value, {stream: true}); } catch { throw fail('invalid_utf8', 400); }\n\t\t\t\t\t// The allowance is refused here, before a shard or Cloudflare's own SQLITE_FULL can be reached.\n\t\t\t\t\tconst live = this.state(), r2 = this.r2Month();\n\t\t\t\t\tif (!initial && live.files >= LIMITS.files) throw fail('workspace_allowance_reached', 507);\n\t\t\t\t\t// What the Durable Objects hold: R2's bytes are not theirs. A chunk with no room there goes to R2 when it can.\n\t\t\t\t\tconst here = live.bytes - r2.live - (initial ? initial.bytes - this.r2Bytes(initial.etag) : 0) + (total - r2Staged) + value.byteLength;\n\t\t\t\t\tconst doRoom = here <= LIMITS.totalBytes &&\n\t\t\t\t\t\tthis.sql.databaseSize + Math.ceil((live.bytes + live.trash_bytes - r2.live - r2.trash + (total - r2Staged) + value.byteLength) * OVERHEAD) <= ACCOUNT_BYTES;\n\t\t\t\t\tif ((await this.stage(etag, ordinal++, value, doRoom)) === 'r2') r2Staged += value.byteLength;\n\t\t\t\t\ttotal += value.byteLength;\n\t\t\t\t\tawait this.ctx.storage.sync();\n\t\t\t\t}\n\t\t\t\tif (done) break;\n\t\t\t}\n\t\t\ttransfer.signal.throwIfAborted();\n\t\t\tif (length !== null && total !== Number(length)) throw fail('incomplete_body', 400);\n\t\t\tif (text) try { text.decode(); } catch { throw fail('invalid_utf8', 400); }\n\t\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\t\tconst current = this.lookup(info.path), state = this.state();\n\t\t\t\tif (create ? !!current : !current || quote(current.etag) !== match) throw fail('file_changed', 412);\n\t\t\t\tif (current && !current.sharded) this.unpinned(current.etag);\n\t\t\t\tconst nextBytes = state.bytes - (current?.bytes || 0) + total, nextFiles = state.files + (current ? 0 : 1);\n\t\t\t\tconst guard = this.r2Month(), freed = current?.sharded ? this.r2Bytes(current.etag) : 0, nextR2Live = guard.live - freed + r2Staged;\n\t\t\t\tif (nextBytes - nextR2Live > LIMITS.totalBytes || nextFiles > LIMITS.files) throw fail('workspace_allowance_reached', 507);\n\t\t\t\tthis.sql.exec('UPDATE r2_state SET live=? WHERE id=1', nextR2Live);\n\t\t\t\tif (current) this.retire(current);\n\t\t\t\tthis.sql.exec('INSERT INTO files(path,etag,bytes,type,sharded) VALUES(?,?,?,?,1) ON CONFLICT(path) DO UPDATE SET etag=excluded.etag,bytes=excluded.bytes,type=excluded.type,sharded=1',\n\t\t\t\t\tinfo.path, etag, total, type);\n\t\t\t\tthis.sql.exec('UPDATE totals SET bytes=?,files=?,revision=revision+1 WHERE id=1', nextBytes, nextFiles);\n\t\t\t\tthis.change(info.path, total, etag, state.revision + 1);\n\t\t\t\tthis.sql.exec('DELETE FROM uploads WHERE etag=?', etag);\n\t\t\t\tif (this.sql.databaseSize > DATABASE_BYTES) throw fail('workspace_allowance_reached', 507);\n\t\t\t});\n\t\t\tpublished = true;\n\t\t\tawait this.ctx.storage.sync();\n\t\t\tthis.ctx.waitUntil(this.settleDrops());\n\t\t\treturn json({path: info.path, bytes: total, etag}, 200, {ETag: quote(etag)});\n\t\t} catch (error) {\n\t\t\tthrow !published && transfer.signal.aborted ? transfer.signal.reason : error;\n\t\t} finally {\n\t\t\tif (!published) {\n\t\t\t\tawait reader?.cancel().catch(() => {});\n\t\t\t\ttry {\n\t\t\t\t\tthis.ctx.storage.transactionSync(() => this.dropUpload(etag));\n\t\t\t\t\tawait this.ctx.storage.sync();\n\t\t\t\t\tthis.ctx.waitUntil(this.settleDrops());\n\t\t\t\t} catch { /* The next admission or constructor must clean this unpublished stage first. */ }\n\t\t\t}\n\t\t\treader?.releaseLock();\n\t\t\tthis.uploads.delete(etag);\n\t\t\ttransfer.release();\n\t\t}\n\t}\n\tasync remove(request, info) {\n\t\tconst match = request.headers.get('If-Match');\n\t\tif (!ETAG.test(match || '') || request.headers.has('If-None-Match')) throw fail('precondition_required', 428);\n\t\tconst now = Date.now(), retainedPath = info.hidden ? null : `\${REMOVED_PREFIX}\${new Date(now).toISOString().replace(/[:.]/g, '-')}-\${crypto.randomUUID()}/\${info.path}`;\n\t\tconst removed = this.ctx.storage.transactionSync(() => {\n\t\t\tconst current = this.lookup(info.path);\n\t\t\tif (!current) return false;\n\t\t\tif (quote(current.etag) !== match) throw fail('file_changed', 412);\n\t\t\tif (!current.sharded) this.unpinned(current.etag);\n\t\t\tif (info.hidden) {\n\t\t\t\t// A history or removed-note copy is itself the second copy: it is deleted for good, nothing is kept of it.\n\t\t\t\tconst state = this.state(), r2 = current.sharded ? this.r2Bytes(current.etag) : 0;\n\t\t\t\tthis.retire(current);\n\t\t\t\tthis.sql.exec('DELETE FROM files WHERE path=?', info.path);\n\t\t\t\tthis.sql.exec('UPDATE totals SET bytes=bytes-?,files=files-1,revision=revision+1 WHERE id=1', current.bytes);\n\t\t\t\tif (r2) this.sql.exec('UPDATE r2_state SET live=max(0,live-?) WHERE id=1', r2);\n\t\t\t\tthis.change(info.path, null, null, state.revision + 1);\n\t\t\t\treturn true;\n\t\t\t}\n\t\t\t// The exact original chunks change names atomically. A crash cannot delete the only source copy.\n\t\t\tthis.sql.exec('UPDATE files SET path=?,removed_at=? WHERE path=?', retainedPath, now, info.path);\n\t\t\tconst state = this.state(), moved = current.sharded ? this.r2Bytes(current.etag) : 0;\n\t\t\tlet r2Live = this.r2Month().live - moved, r2Trash = this.r2Month().trash + moved;\n\t\t\tlet trashBytes = state.trash_bytes + current.bytes, trashFiles = state.trash_files + 1;\n\t\t\tfor (const old of this.sql.exec('SELECT path,etag,bytes,removed_at,sharded FROM files WHERE removed_at IS NOT NULL ORDER BY removed_at,path').toArray()) {\n\t\t\t\tif (old.removed_at >= now - REMOVED.days * 86_400_000 && trashBytes <= REMOVED.bytes && trashFiles <= REMOVED.copies) break;\n\t\t\t\tif (!old.sharded) this.unpinned(old.etag);\n\t\t\t\tif (old.sharded) r2Trash -= this.r2Bytes(old.etag);\n\t\t\t\tthis.retire(old);\n\t\t\t\tthis.sql.exec('DELETE FROM files WHERE path=?', old.path);\n\t\t\t\ttrashBytes -= old.bytes; trashFiles--;\n\t\t\t}\n\t\t\tthis.sql.exec('UPDATE totals SET bytes=bytes-?,files=files-1,trash_bytes=?,trash_files=?,revision=revision+1 WHERE id=1',\n\t\t\t\tcurrent.bytes, trashBytes, trashFiles);\n\t\t\tthis.sql.exec('UPDATE r2_state SET live=?,trash=? WHERE id=1', Math.max(0, r2Live), Math.max(0, r2Trash));\n\t\t\tthis.change(info.path, null, null, state.revision + 1);\n\t\t\treturn true;\n\t\t});\n\t\tawait this.ctx.storage.sync();\n\t\tthis.ctx.waitUntil(this.settleDrops());\n\t\treturn removed ? new Response(null, {status: 204}) : json({error: 'missing'}, 404);\n\t}\n\tasync verifyDevice(request) {\n\t\tif (request.headers.get(INTERNAL_AUTH_MODE) !== 'device') return null;\n\t\tconst token = request.headers.get(INTERNAL_DEVICE_AUTH) || '';\n\t\tif (!isDeviceToken(token)) throw fail('sign_in_required', 401);\n\t\tconst hash = await sha256Hex(token);\n\t\tconst row = this.sql.exec('SELECT id,name,last_seen FROM devices WHERE key_hash=?', hash).toArray()[0];\n\t\tif (!row) throw fail('sign_in_required', 401);\n\t\tconst now = Date.now();\n\t\tif (now - row.last_seen >= 1000) {\n\t\t\tthis.sql.exec('UPDATE devices SET last_seen=? WHERE id=?', now, row.id);\n\t\t\tawait this.ctx.storage.sync();\n\t\t}\n\t\treturn {id: row.id, name: row.name};\n\t}\n\tasync mintDevice(request) {\n\t\tif (request.headers.get(INTERNAL_AUTH_MODE) !== 'oauth') throw fail('device_key_forbidden', 403);\n\t\tconst raw = await boundedBody(request, 1024);\n\t\tlet payload = {};\n\t\tif (raw.byteLength) {\n\t\t\ttry { payload = JSON.parse(decode.decode(raw)); } catch { throw fail('invalid_device', 400); }\n\t\t\tif (!payload || typeof payload !== 'object' || Array.isArray(payload) ||\n\t\t\t\tObject.keys(payload).some(k => k !== 'name')) throw fail('invalid_device', 400);\n\t\t}\n\t\tconst name = cleanDeviceName(payload.name), deviceKey = 'rpk_' + base64Url(crypto.getRandomValues(new Uint8Array(32)));\n\t\tconst keyHash = await sha256Hex(deviceKey), id = crypto.randomUUID(), now = Date.now();\n\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\tconst count = this.sql.exec('SELECT count(*) AS n FROM devices').one().n;\n\t\t\tif (count >= MAX_DEVICES) throw fail('device_limit_reached', 409);\n\t\t\tif (this.sql.databaseSize + 512 > DATABASE_BYTES) throw fail('workspace_allowance_reached', 507);\n\t\t\tthis.sql.exec('INSERT INTO devices(id,key_hash,name,created_at,last_seen) VALUES(?,?,?,?,?)', id, keyHash, name, now, now);\n\t\t});\n\t\tawait this.ctx.storage.sync();\n\t\treturn json({device: {id, name, createdAt: now, lastSeen: now}, deviceKey});\n\t}\n\tlistDevices(currentDevice) {\n\t\tconst rows = this.sql.exec('SELECT id,name,created_at,last_seen FROM devices ORDER BY last_seen DESC,created_at DESC,id ASC').toArray();\n\t\treturn json({devices: rows.map(row => ({id: row.id, name: row.name, createdAt: row.created_at,\n\t\t\tlastSeen: row.last_seen, current: currentDevice?.id === row.id}))});\n\t}\n\tasync removeDevice(url) {\n\t\tif ([...url.searchParams.keys()].some(k => k !== 'id') || url.searchParams.getAll('id').length !== 1) throw fail('invalid_query', 400);\n\t\tconst id = url.searchParams.get('id') || '';\n\t\tif (!DEVICE_ID.test(id)) throw fail('invalid_device', 400);\n\t\tconst existed = this.ctx.storage.transactionSync(() => {\n\t\t\tconst found = this.sql.exec('SELECT id FROM devices WHERE id=?', id).toArray()[0];\n\t\t\tif (!found) return false;\n\t\t\tthis.sql.exec('DELETE FROM devices WHERE id=?', id);\n\t\t\treturn true;\n\t\t});\n\t\tif (existed) await this.ctx.storage.sync();\n\t\treturn existed ? json({removed: true, id}) : json({error: 'missing'}, 404);\n\t}\n\tasync devicesRoute(request, url, currentDevice) {\n\t\tif (request.headers.get('X-Rapier-Workspace') !== this.workspaceId()) throw fail('workspace_changed', 409);\n\t\tif (request.method === 'POST') {\n\t\t\tif (url.search) throw fail('invalid_query', 400);\n\t\t\treturn await this.mintDevice(request);\n\t\t}\n\t\tif (request.method === 'GET') {\n\t\t\tif (url.search) throw fail('invalid_query', 400);\n\t\t\treturn this.listDevices(currentDevice);\n\t\t}\n\t\tif (request.method === 'DELETE') return await this.removeDevice(url);\n\t\treturn json({error: 'method'}, 405);\n\t}\n\t// Restores the whole workspace to one instant in the last 30 days. The index is this object and the bytes are 32 shard objects, so\n\t// every one of them is taken back to the same time, or none is. R2 holds what a restore may need for as long as the window is open.\n\tasync recovery(request, url) {\n\t\tconst storage = this.ctx.storage;\n\t\tif (typeof storage?.getCurrentBookmark !== 'function' || typeof storage?.getBookmarkForTime !== 'function' ||\n\t\t\ttypeof storage?.onNextSessionRestoreBookmark !== 'function') throw fail('recovery_unavailable', 501);\n\t\tconst parseAt = raw => {\n\t\t\tconst ms = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\\d+\$/.test(raw) ? Number(raw) : typeof raw === 'string' ? Date.parse(raw) : NaN;\n\t\t\tconst now = Date.now();\n\t\t\tif (!Number.isFinite(ms) || ms < now - RECOVERY_DAYS * 86_400_000 || ms > now + 1000) throw fail('invalid_recovery_time', 400);\n\t\t\treturn Math.min(Math.trunc(ms), now);\n\t\t};\n\t\tconst shards = [...Array(SHARDS).keys()].map(index => shardObject(this.env, index));\n\t\tconst encodeSet = set => COMPOSITE + btoa(JSON.stringify(set)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+\$/, '');\n\t\tconst decodeSet = text => {\n\t\t\ttry {\n\t\t\t\tif (typeof text !== 'string' || !text.startsWith(COMPOSITE) || text.length > 16384) throw 0;\n\t\t\t\tconst set = JSON.parse(atob(text.slice(COMPOSITE.length).replace(/-/g, '+').replace(/_/g, '/')));\n\t\t\t\tconst ok = value => typeof value === 'string' && /^[!-~]{1,256}\$/.test(value);\n\t\t\t\tif (!ok(set?.s) || !Array.isArray(set.h) || set.h.length !== SHARDS || !set.h.every(ok)) throw 0;\n\t\t\t\treturn set;\n\t\t\t} catch { throw fail('invalid_bookmark', 400); }\n\t\t};\n\t\tconst bookmarksAt = async at => ({s: at === null ? await storage.getCurrentBookmark() : await storage.getBookmarkForTime(at),\n\t\t\th: await Promise.all(shards.map(shard => shard.bookmarkAt(at)))});\n\t\tif (request.method === 'GET') {\n\t\t\tif ([...url.searchParams.keys()].some(k => k !== 'at') || url.searchParams.getAll('at').length > 1) throw fail('invalid_query', 400);\n\t\t\tconst base = {ok: true, workspaceId: this.workspaceId(), windowDays: RECOVERY_DAYS, objects: SHARDS + 1, currentBookmark: encodeSet(await bookmarksAt(null))};\n\t\t\tif (!url.searchParams.has('at')) return json(base);\n\t\t\tconst at = parseAt(url.searchParams.get('at'));\n\t\t\treturn json({...base, at, bookmark: encodeSet(await bookmarksAt(at))});\n\t\t}\n\t\tif (request.method !== 'POST') return json({error: 'method'}, 405, {Allow: RECOVERY_METHODS.join(', ')});\n\t\tif (url.search) throw fail('invalid_query', 400);\n\t\tif (this.transfers > 0 || this.uploads.size > 0 || this.pins.size > 0 || this.settling) throw fail('workspace_busy', 503);\n\t\tlet body;\n\t\ttry { body = JSON.parse(decode.decode(await boundedBody(request, 16384))); } catch { throw fail('invalid_recovery', 400); }\n\t\tif (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || (body.bookmark === undefined) === (body.at === undefined)) throw fail('invalid_recovery', 400);\n\t\tconst target = body.bookmark !== undefined ? decodeSet(body.bookmark) : await bookmarksAt(parseAt(body.at));\n\t\t// Every object is asked before any restarts. One that refuses leaves the ones already asked to go back to where they are now.\n\t\tconst undone = {s: null, h: Array(SHARDS).fill(null)}, asked = [];\n\t\ttry {\n\t\t\tawait Promise.all(shards.map(async (shard, index) => { undone.h[index] = await shard.restoreTo(target.h[index]); asked.push(index); }));\n\t\t\tundone.s = await storage.onNextSessionRestoreBookmark(target.s);\n\t\t} catch (error) {\n\t\t\tawait Promise.allSettled(asked.map(index => shards[index].restoreTo(undone.h[index])));\n\t\t\tthrow error?.status ? error : fail('recovery_failed', 503);\n\t\t}\n\t\tawait storage.sync?.();\n\t\tfor (const shard of shards) shard.restartSoon();\n\t\tif (typeof this.ctx.abort === 'function') {\n\t\t\t// The index restarts last, after the shards have.\n\t\t\tthis.ctx.waitUntil(new Promise(resolve => setTimeout(() => { try { this.ctx.abort(); } finally { resolve(); } }, 50)));\n\t\t}\n\t\treturn json({ok: true, workspaceId: this.workspaceId(), restoredObjects: SHARDS + 1, restoredBookmark: encodeSet(target), undoBookmark: encodeSet(undone)});\n\t}\n\tpruneExpiredSignatures(now = Date.now()) {\n\t\tconst expired = this.sql.exec('SELECT id,doc_etag,sig_etag FROM signature_links WHERE expires_at<=? LIMIT 32', now).toArray();\n\t\tif (!expired.length) return;\n\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\tfor (const row of expired) {\n\t\t\t\tif (row.doc_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.doc_etag);\n\t\t\t\tif (row.sig_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.sig_etag);\n\t\t\t\tthis.sql.exec('DELETE FROM signature_links WHERE id=?', row.id);\n\t\t\t}\n\t\t});\n\t\tthis.ctx.waitUntil(this.settleDrops());\n\t}\n\tasync storeSignatureBytes(bytes) {\n\t\tif (!bytes.byteLength || bytes.byteLength > LIMITS.fileBytes) throw fail('body_too_large', bytes.byteLength ? 413 : 400);\n\t\tconst etag = crypto.randomUUID();\n\t\tthis.uploads.add(etag);\n\t\tthis.sql.exec('INSERT INTO uploads VALUES(?)', etag);\n\t\tlet published = false;\n\t\ttry {\n\t\t\tfor (let offset = 0, ordinal = 0; offset < bytes.byteLength; offset += CHUNK_BYTES, ordinal++) {\n\t\t\t\tconst slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + CHUNK_BYTES));\n\t\t\t\tconst doRoom = this.sql.databaseSize + slice.byteLength <= DATABASE_BYTES;\n\t\t\t\tawait this.stage(etag, ordinal, slice, doRoom);\n\t\t\t}\n\t\t\tthis.sql.exec('DELETE FROM uploads WHERE etag=?', etag);\n\t\t\tpublished = true;\n\t\t\tawait this.ctx.storage.sync();\n\t\t\treturn etag;\n\t\t} finally {\n\t\t\tthis.uploads.delete(etag);\n\t\t\tif (!published) {\n\t\t\t\ttry { this.ctx.storage.transactionSync(() => this.dropUpload(etag)); await this.ctx.storage.sync(); } catch {}\n\t\t\t}\n\t\t}\n\t}\n\tasync loadSignatureBytes(etag, expectedBytes) {\n\t\tconst parts = this.sql.exec('SELECT ordinal,location,bytes FROM parts WHERE etag=? ORDER BY ordinal', etag).toArray();\n\t\tconst out = new Uint8Array(expectedBytes);\n\t\tlet offset = 0;\n\t\tfor (let i = 0; i < parts.length; i++) {\n\t\t\tconst buf = await this.fetchChunk(parts[i].location, etag, parts[i].ordinal);\n\t\t\tconst chunk = new Uint8Array(buf);\n\t\t\tout.set(chunk, offset);\n\t\t\toffset += chunk.byteLength;\n\t\t}\n\t\tif (offset !== expectedBytes) throw fail('incomplete_file', 503);\n\t\treturn out;\n\t}\n\temailBindingStep() {\n\t\treturn 'In Cloudflare, onboard a domain in Email Service, verify your destination address, and bind EMAIL on rapier-sync.';\n\t}\n\tasync signatureRoute(request, url) {\n\t\tif (url.search) throw fail('invalid_query', 400);\n\t\tconst now = Date.now();\n\t\tthis.pruneExpiredSignatures(now);\n\t\tconst authMode = request.headers.get(INTERNAL_AUTH_MODE) || '';\n\t\tif (url.pathname === '/signature/s/email-status') {\n\t\t\tif (!authMode) throw fail('sign_in_required', 401);\n\t\t\tif (request.method !== 'GET') return json({error: 'method'}, 405, {Allow: 'GET'});\n\t\t\tconst bound = typeof this.env.EMAIL?.send === 'function';\n\t\t\treturn json({emailBound: bound, step: bound ? '' : this.emailBindingStep()});\n\t\t}\n\t\tconst match = /^\\/signature\\/s\\/([A-Za-z0-9_-]{22})\$/.exec(url.pathname);\n\t\tif (!match) return json({error: 'invalid_id'}, 400);\n\t\tconst id = match[1];\n\t\tconst checkSender = async row => {\n\t\t\tconst tok = (request.headers.get('X-Rapier-Sender') || '').trim();\n\t\t\tif (!/^[A-Za-z0-9_-]{22,128}\$/.test(tok)) throw fail('forbidden', 403);\n\t\t\tconst digest = await sha256Hex(tok);\n\t\t\tif (digest.length !== row.sender_hash.length) throw fail('forbidden', 403);\n\t\t\tlet diff = 0;\n\t\t\tfor (let i = 0; i < digest.length; i++) diff |= digest.charCodeAt(i) ^ row.sender_hash.charCodeAt(i);\n\t\t\tif (diff !== 0) throw fail('forbidden', 403);\n\t\t};\n\t\tif (request.method === 'PUT' && authMode) {\n\t\t\tconst rawMeta = (request.headers.get('X-Rapier-Meta') || '').trim();\n\t\t\tif (!rawMeta || rawMeta.length > 2048) throw fail('invalid_meta', 400);\n\t\t\tlet meta;\n\t\t\ttry {\n\t\t\t\tconst padded = rawMeta.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((rawMeta.length + 3) % 4);\n\t\t\t\tconst bin = atob(padded), u8 = new Uint8Array(bin.length);\n\t\t\t\tfor (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);\n\t\t\t\tmeta = JSON.parse(decode.decode(u8));\n\t\t\t} catch { throw fail('invalid_meta', 400); }\n\t\t\tconst senderHash = typeof meta?.senderHash === 'string' ? meta.senderHash.toLowerCase() : '';\n\t\t\tconst ttl = meta?.ttlSeconds === undefined ? 604800 : Number(meta.ttlSeconds);\n\t\t\tif (!/^[0-9a-f]{64}\$/.test(senderHash) || ![86400, 604800, 2592000].includes(ttl)) throw fail('invalid_meta', 400);\n\t\t\tconst notifyEmail = typeof meta.notifyEmail === 'string' && meta.notifyEmail.trim() ? meta.notifyEmail.trim().slice(0, 254) : null;\n\t\t\tif (notifyEmail && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+\$/.test(notifyEmail)) throw fail('invalid_email', 400);\n\t\t\tconst emailFrom = typeof meta.emailFrom === 'string' && meta.emailFrom.trim() ? meta.emailFrom.trim().slice(0, 254) : null;\n\t\t\tif (this.sql.exec('SELECT 1 FROM signature_links WHERE id=?', id).toArray().length) return json({error: 'already_exists'}, 409);\n\t\t\tconst docBytes = await boundedBody(request, LIMITS.fileBytes);\n\t\t\tconst docEtag = await this.storeSignatureBytes(docBytes);\n\t\t\tconst expiresAt = now + ttl * 1000;\n\t\t\tconst emailBound = typeof this.env.EMAIL?.send === 'function';\n\t\t\tconst initialEmailStatus = !notifyEmail ? null : emailBound ? 'armed' : 'binding_missing';\n\t\t\tthis.sql.exec('INSERT INTO signature_links(id,sender_hash,doc_etag,doc_bytes,sig_etag,sig_bytes,expires_at,created_at,signed_at,notify_email,email_from,email_status) VALUES(?,?,?,?,NULL,NULL,?,?,NULL,?,?,?)',\n\t\t\t\tid, senderHash, docEtag, docBytes.byteLength, expiresAt, now, notifyEmail, emailFrom, initialEmailStatus);\n\t\t\tawait this.ctx.storage.sync();\n\t\t\treturn json({ok: true, id, expiresAt, emailBound, emailStep: notifyEmail && !emailBound ? this.emailBindingStep() : ''}, 201);\n\t\t}\n\t\tconst row = this.sql.exec('SELECT * FROM signature_links WHERE id=?', id).toArray()[0];\n\t\tif (!row || row.expires_at <= now) {\n\t\t\tif (row) this.pruneExpiredSignatures(row.expires_at);\n\t\t\treturn json({error: 'expired'}, 404);\n\t\t}\n\t\tif (request.method === 'PUT') {\n\t\t\tif (row.sig_etag !== null) return json({error: 'already_signed'}, 409);\n\t\t\tconst sigBytes = await boundedBody(request, LIMITS.fileBytes);\n\t\t\tconst sigEtag = await this.storeSignatureBytes(sigBytes);\n\t\t\tconst won = this.ctx.storage.transactionSync(() => {\n\t\t\t\tconst cur = this.sql.exec('SELECT sig_etag FROM signature_links WHERE id=? AND expires_at>?', id, now).toArray()[0];\n\t\t\t\tif (!cur || cur.sig_etag !== null) return false;\n\t\t\t\tthis.sql.exec('UPDATE signature_links SET sig_etag=?,sig_bytes=?,signed_at=? WHERE id=?', sigEtag, sigBytes.byteLength, now, id);\n\t\t\t\treturn true;\n\t\t\t});\n\t\t\tif (!won) {\n\t\t\t\tthis.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', sigEtag);\n\t\t\t\tthis.ctx.waitUntil(this.settleDrops());\n\t\t\t\treturn json({error: 'already_signed'}, 409);\n\t\t\t}\n\t\t\tlet emailStatus = row.email_status;\n\t\t\tif (row.notify_email) {\n\t\t\t\tif (typeof this.env.EMAIL?.send === 'function') {\n\t\t\t\t\tconst domain = row.notify_email.split('@')[1] || 'example.com';\n\t\t\t\t\tconst senderAddr = row.email_from || ('noreply@' + domain);\n\t\t\t\t\ttry {\n\t\t\t\t\t\tawait this.env.EMAIL.send({\n\t\t\t\t\t\t\tto: row.notify_email,\n\t\t\t\t\t\t\tfrom: senderAddr,\n\t\t\t\t\t\t\tsubject: 'Document signed',\n\t\t\t\t\t\t\ttext: 'A document you sent for signature in Rapier has been signed.\\nID: ' + id,\n\t\t\t\t\t\t});\n\t\t\t\t\t\temailStatus = 'sent';\n\t\t\t\t\t} catch (err) {\n\t\t\t\t\t\tconst code = String(err?.code || err?.message || '');\n\t\t\t\t\t\temailStatus = /RECIPIENT/i.test(code)\n\t\t\t\t\t\t\t? 'Click the verification link Cloudflare emailed to your destination address.'\n\t\t\t\t\t\t\t: this.emailBindingStep();\n\t\t\t\t\t}\n\t\t\t\t} else {\n\t\t\t\t\temailStatus = this.emailBindingStep();\n\t\t\t\t}\n\t\t\t\tthis.sql.exec('UPDATE signature_links SET email_status=? WHERE id=?', emailStatus, id);\n\t\t\t}\n\t\t\tawait this.ctx.storage.sync();\n\t\t\treturn json({ok: true, status: 'Signed', signedAt: new Date(now).toISOString(), emailStatus});\n\t\t}\n\t\tif (request.method === 'DELETE') {\n\t\t\tawait checkSender(row);\n\t\t\tthis.ctx.storage.transactionSync(() => {\n\t\t\t\tif (row.doc_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.doc_etag);\n\t\t\t\tif (row.sig_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.sig_etag);\n\t\t\t\tthis.sql.exec('DELETE FROM signature_links WHERE id=?', id);\n\t\t\t});\n\t\t\tawait this.ctx.storage.sync();\n\t\t\tthis.ctx.waitUntil(this.settleDrops());\n\t\t\treturn json({deleted: true, id});\n\t\t}\n\t\tif (request.method === 'GET' || request.method === 'HEAD') {\n\t\t\tif (request.headers.has('X-Rapier-Sender')) {\n\t\t\t\tawait checkSender(row);\n\t\t\t\tconst signed = row.sig_etag !== null;\n\t\t\t\tif ((request.headers.get('Accept') || '').includes('application/octet-stream')) {\n\t\t\t\t\tif (!signed) return json({error: 'waiting'}, 409);\n\t\t\t\t\tconst bytes = request.method === 'HEAD' ? null : await this.loadSignatureBytes(row.sig_etag, row.sig_bytes);\n\t\t\t\t\treturn new Response(bytes, {status: 200, headers: {'Content-Type': 'application/octet-stream', 'Content-Length': String(row.sig_bytes), 'Cache-Control': 'no-store'}});\n\t\t\t\t}\n\t\t\t\treturn json({status: signed ? 'Signed' : 'Waiting', signedAt: signed ? new Date(row.signed_at).toISOString() : null, expiresAt: row.expires_at, emailStatus: row.email_status || null});\n\t\t\t}\n\t\t\tif (row.sig_etag !== null) return json({error: 'already_signed'}, 409);\n\t\t\tconst bytes = request.method === 'HEAD' ? null : await this.loadSignatureBytes(row.doc_etag, row.doc_bytes);\n\t\t\treturn new Response(bytes, {status: 200, headers: {'Content-Type': 'application/octet-stream', 'Content-Length': String(row.doc_bytes), 'Cache-Control': 'no-store'}});\n\t\t}\n\t\treturn json({error: 'method'}, 405, {Allow: 'GET, HEAD, PUT, DELETE'});\n\t}\n\tasync handle(request) {\n\t\ttry {\n\t\t\tconst currentDevice = await this.verifyDevice(request);\n\t\t\tconst url = new URL(request.url);\n\t\t\tif (url.pathname.startsWith('/signature/s/')) return await this.signatureRoute(request, url);\n\t\t\tif (url.pathname === '/health' && request.method === 'GET') {\n\t\t\t\tif (url.search) throw fail('invalid_query', 400);\n\t\t\t\tconst version = workerVersion(this.env);\n\t\t\t\tif (!version) throw fail('worker_misconfigured');\n\t\t\t\treturn json({ok: true, service: 'rapier-cloudflare-sync', version, storage: 'sqlite', r2: Boolean(this.env.R2), workspaceId: this.workspaceId()});\n\t\t\t}\n\t\t\tif (url.pathname === '/workspace/storage') {\n\t\t\t\tif (url.search) throw fail('invalid_query', 400);\n\t\t\t\tif (request.headers.get('X-Rapier-Workspace') !== this.workspaceId()) throw fail('workspace_changed', 409);\n\t\t\t\tif (request.method === 'GET') return json(this.storageStatus());\n\t\t\t\treturn request.method === 'PUT' ? await this.configureStorage(request) : json({error: 'method'}, 405);\n\t\t\t}\n\t\t\tif (url.pathname === '/workspace/devices') return await this.devicesRoute(request, url, currentDevice);\n\t\t\tif (url.pathname !== '/workspace/files' && url.pathname !== '/workspace/recovery') return json({error: 'missing'}, 404);\n\t\t\tif (request.headers.get('X-Rapier-Workspace') !== this.workspaceId()) throw fail('workspace_changed', 409);\n\t\t\tif (url.pathname === '/workspace/recovery') return await this.recovery(request, url);\n\t\t\tif (!url.searchParams.has('path')) {\n\t\t\t\tif (request.method !== 'GET') return json({error: 'method'}, 405);\n\t\t\t\tif ([...url.searchParams.keys()].some(k => !['prefix', 'since', 'cursor'].includes(k)) ||\n\t\t\t\t\t['prefix', 'since', 'cursor'].some(k => url.searchParams.getAll(k).length > 1)) throw fail('invalid_query', 400);\n\t\t\t\treturn this.list(url);\n\t\t\t}\n\t\t\tif ([...url.searchParams.keys()].some(k => k !== 'path') || url.searchParams.getAll('path').length !== 1) throw fail('invalid_path', 400);\n\t\t\tconst info = filePath(url.searchParams.get('path'));\n\t\t\tif (request.method === 'GET' || request.method === 'HEAD') return this.read(request, info);\n\t\t\tif (info.retained) throw fail('recovery_read_only', 403);\n\t\t\tif (request.method === 'PUT') return await this.put(request, info);\n\t\t\tif (request.method === 'DELETE') return await this.remove(request, info);\n\t\t\treturn json({error: 'method'}, 405);\n\t\t} catch (error) { return failure(error); }\n\t}\n\tasync fetch(request) {\n\t\tconst response = await this.handle(request), headers = new Headers(response.headers);\n\t\tif (response.status !== 401 && response.status !== 403) {\n\t\t\ttry { headers.set('X-Rapier-Workspace', this.workspaceId()); }\n\t\t\tcatch (error) { if (response.status !== 429 && response.status < 500) return failure(error); }\n\t\t}\n\t\treturn new Response(response.body, {status: response.status, headers});\n\t}\n}\n\nconst SIG_ALLOWED_HEADERS = new Set(['authorization', 'content-type', 'accept', 'x-rapier-sender', 'x-rapier-meta']);\n\nexport default {\n\tasync fetch(request, env) {\n\t\tconst url = new URL(request.url);\n\t\tif ((request.method === 'GET' || request.method === 'HEAD') && !url.search && /^\\/s\\/[A-Za-z0-9_-]{22}\$/.test(url.pathname)) {\n\t\t\tconst target = (typeof env?.RAPIER_SIGNATURE_PAGE === 'string' && env.RAPIER_SIGNATURE_PAGE) || (ORIGIN + '/signature');\n\t\t\treturn new Response(null, {status: 302, headers: {Location: target, 'Cache-Control': 'no-store'}});\n\t\t}\n\t\tconst allowedOrigin = (typeof env?.RAPIER_ALLOWED_ORIGIN === 'string' && env.RAPIER_ALLOWED_ORIGIN) || ORIGIN;\n\t\tconst isSig = url.pathname.startsWith('/signature/s/');\n\t\tconst origin = request.headers.get('Origin'), cors = origin === ORIGIN || (isSig && origin === allowedOrigin);\n\t\tconst referer = request.headers.get('Referer'), mode = request.headers.get('Sec-Fetch-Mode');\n\t\tlet badReferer = false;\n\t\tif (referer !== null) { try { const ro = new URL(referer).origin; badReferer = ro !== ORIGIN && !(isSig && ro === allowedOrigin); } catch { badReferer = true; } }\n\t\tif (badReferer || mode === 'navigate' || (origin === null ? [...request.headers.keys()].some(h => h.startsWith('sec-fetch-')) : !cors)) {\n\t\t\treturn new Response(null, {status: 403, headers: {Vary: 'Origin'}});\n\t\t}\n\t\tconst route = isSig ? METHODS : url.pathname === '/workspace/files' ? METHODS : url.pathname === '/workspace/devices' ? DEVICE_METHODS : url.pathname === '/workspace/storage' ? ['GET', 'PUT'] : url.pathname === '/workspace/recovery' ? RECOVERY_METHODS : url.pathname === '/health' ? ['GET'] : [];\n\t\tconst sigCors = isSig ? {...CORS, 'Access-Control-Allow-Origin': origin || allowedOrigin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-Rapier-Sender, X-Rapier-Meta'} : CORS;\n\t\tif (request.method === 'OPTIONS') {\n\t\t\tconst headers = (request.headers.get('Access-Control-Request-Headers') || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);\n\t\t\tconst allowedSet = isSig ? SIG_ALLOWED_HEADERS : ALLOWED_HEADERS;\n\t\t\treturn new Response(null, {status: cors && route.includes(request.headers.get('Access-Control-Request-Method')) && headers.every(h => allowedSet.has(h)) ? 204 : 403,\n\t\t\t\theaders: cors ? {...sigCors, 'Access-Control-Max-Age': '600'} : {Vary: 'Origin'}});\n\t\t}\n\t\tlet response;\n\t\ttry {\n\t\t\tif (!route.length) response = json({error: 'missing'}, 404);\n\t\t\telse if (!route.includes(request.method)) response = json({error: 'method'}, 405, {Allow: route.join(', ')});\n\t\t\telse if (isSig && !request.headers.has('Authorization') && url.pathname !== '/signature/s/email-status') {\n\t\t\t\tconst cleanHeaders = new Headers(request.headers);\n\t\t\t\tcleanHeaders.delete(INTERNAL_AUTH_MODE);\n\t\t\t\tcleanHeaders.delete(INTERNAL_DEVICE_AUTH);\n\t\t\t\tresponse = await env.FILES.getByName('sync').fetch(new Request(request, {headers: cleanHeaders}));\n\t\t\t} else {\n\t\t\t\tconst auth = await authenticateRequest(request, env);\n\t\t\t\tresponse = await forwardAuthorized(request, env, auth);\n\t\t\t}\n\t\t} catch (error) { response = failure(error); }\n\t\tif (!cors) return response;\n\t\tconst headers = new Headers(response.headers);\n\t\tfor (const [name, value] of Object.entries(sigCors)) headers.set(name, value);\n\t\treturn new Response(response.body, {status: response.status, headers});\n\t},\n};\n"

    private val ACCOUNT_ID = Regex("[a-f0-9]{32}", RegexOption.IGNORE_CASE)
    private val SUBDOMAIN = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", RegexOption.IGNORE_CASE)

    data class Account(val id: String, val name: String)
    data class Result(val accountId: String, val scriptName: String, val subdomain: String, val endpoint: String)
    internal val WORKSPACE_ID = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")

    private class Reply(val status: Int, val headers: Map<String, String>, val bytes: ByteArray) {
        fun json(): JSONObject = try { JSONObject(String(bytes, Charsets.UTF_8)) }
            catch (_: Exception) { throw Refusal("RESPONSE", "Cloudflare returned an unreadable setup response.") }
    }

    private fun apiCall(exchange: Exchange, apiOrigin: String, token: String, method: String, path: String,
        headers: List<Pair<String, String>> = emptyList(), body: ByteArray? = null, check: () -> Unit = {}): Reply {
        check()
        if (token.isEmpty() || token.length > 32768 || token.any { it <= ' ' || it > '~' })
            throw Refusal("AUTH", "Sign in to Cloudflare again.")
        val sink = ByteArrayOutputStream()
        val reqHeaders = listOf("Authorization" to "Bearer $token", "Accept" to "application/json") + headers
        val response = try { exchange.send(Exchange.Request(method, "$apiOrigin$path", reqHeaders, null, body, check), sink, 4L * 1024 * 1024) }
            catch (e: Refusal) { throw e }
            catch (_: Exception) { throw Refusal("NETWORK", "Cloudflare did not answer; nothing was changed.") }
        check()
        if (response.status in 300..399) throw Refusal("REDIRECT", "Cloudflare redirected the setup request.")
        if (response.status == 401) throw Refusal("AUTH", "Sign in to Cloudflare again.")
        if (response.status == 429) throw Refusal("RATE", "Cloudflare is limiting requests; try again shortly.")
        if (response.status >= 500) throw Refusal("SERVER", "Cloudflare is not answering for now; try again.")
        return Reply(response.status, response.headers, sink.toByteArray())
    }

    private fun envelope(reply: Reply, what: String): Any? {
        val root = reply.json()
        if (root.opt("success") != true) throw Refusal("PROVIDER", "Cloudflare refused $what (HTTP ${reply.status}).")
        return root.opt("result")
    }

    fun listAccounts(bearer: () -> String, exchange: Exchange, check: () -> Unit = {}, apiOrigin: String = SyncPolicy.API_ORIGIN): List<Account> {
        val out = ArrayList<Account>(); val seen = HashSet<String>(); var bytes = 256
        fun invalid(): Nothing = throw Refusal("RESPONSE", "Cloudflare returned an unreadable or incomplete account list.")
        fun number(value: Any?): Long? {
            val raw = (value as? Number)?.toDouble() ?: return null
            return raw.takeIf { it.isFinite() && it >= 0 && it <= 9007199254740991.0 && it == it.toLong().toDouble() }?.toLong()
        }
        for (page in 1..1000) {
            val suffix = if (page == 1) "" else "&page=$page"
            val reply = apiCall(exchange, apiOrigin, bearer(), "GET", "/client/v4/accounts?per_page=50$suffix", check = check)
            if (reply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant account read access.")
            if (reply.status != 200) throw Refusal("HTTP", "Cloudflare account lookup failed (HTTP ${reply.status}).")
            val body = reply.json()
            if (body.opt("success") != true) throw Refusal("PROVIDER", "Cloudflare refused account discovery.")
            val rows = body.optJSONArray("result") ?: invalid()
            val info = body.optJSONObject("result_info")
            val size = if (info?.has("per_page") == true) number(info.opt("per_page")) ?: invalid() else 50L
            val count = if (info?.has("total_count") == true) number(info.opt("total_count")) ?: invalid() else null
            val last = if (info?.has("total_pages") == true) number(info.opt("total_pages")) ?: invalid()
                else count?.let { if (size == 0L) invalid() else (it + size - 1) / size }
            if (size !in 1L..50L || rows.length() > size ||
                info?.has("page") == true && number(info.opt("page")) != page.toLong() ||
                count != null && count < out.size + rows.length() ||
                last != null && page > maxOf(1L, last)) invalid()
            for (i in 0 until rows.length()) {
                val row = rows.optJSONObject(i) ?: invalid()
                val raw = row.opt("id") as? String ?: invalid()
                if (!ACCOUNT_ID.matches(raw)) invalid()
                val id = raw.lowercase()
                if (!seen.add(id)) invalid()
                val name = (row.opt("name") as? String)?.trim()?.ifEmpty { id } ?: id
                bytes += JSONObject().put("id", id).put("name", name).toString().toByteArray(Charsets.UTF_8).size + 1
                if (bytes > 1024 * 1024) throw Refusal("TOO_LARGE", "Cloudflare returned too much account data.")
                out += Account(id, name)
            }
            if (if (last == null) rows.length() < size else page >= last) {
                if (count != null && out.size.toLong() != count) invalid()
                return out
            }
            if (rows.length() == 0) invalid()
        }
        throw Refusal("TOO_LARGE", "Cloudflare returned too many account pages.")
    }

    private fun chooseAccount(accounts: List<Account>, requested: String?): String {
        if (accounts.isEmpty()) throw Refusal("SCOPE", "Cloudflare returned no account for this sign-in.")
        if (!requested.isNullOrBlank()) {
            if (!ACCOUNT_ID.matches(requested)) throw Refusal("CONFIG", "Choose a valid Cloudflare account ID.")
            val wanted = requested.lowercase()
            return accounts.firstOrNull { it.id == wanted }?.id
                ?: throw Refusal("AUTHORITY", "This sign-in does not reach the connected Cloudflare account.")
        }
        if (accounts.size == 1) return accounts.single().id
        throw Refusal("ACCOUNT_CHOICE", "This sign-in covers ${accounts.size} Cloudflare accounts; enter the account ID to use.")
    }

    private fun ownedWorkerVersion(result: JSONObject?, accountId: String): OwnedWorker? {
        val bindings = result?.optJSONArray("bindings") ?: return null
        if (bindings.length() != 3 && bindings.length() != 4 && bindings.length() != 5) return null
        if (result.opt("logpush") == true || (result.optJSONArray("tail_consumers")?.length() ?: 0) > 0 ||
            result.optJSONObject("observability")?.opt("enabled") == true ||
            result.optJSONObject("observability")?.optJSONObject("logs")?.opt("enabled") == true) return null
        val byName = HashMap<String, JSONObject>()
        for (i in 0 until bindings.length()) {
            val binding = bindings.optJSONObject(i) ?: return null
            val name = binding.opt("name") as? String ?: return null
            if (name.isEmpty() || byName.put(name, binding) != null) return null
        }
        val files = byName["FILES"]; val account = byName["RAPIER_ACCOUNT_ID"]; val version = byName["RAPIER_SYNC_WORKER_VERSION"]
        val script = files?.opt("script_name"); val environment = files?.opt("environment"); val namespace = files?.opt("dispatch_namespace")
        val owned = files?.optString("type") == "durable_object_namespace" && files.optString("class_name") == "CloudflareSyncFiles" &&
            (script == null || script == JSONObject.NULL || script == "" || script == SCRIPT) &&
            (environment == null || environment == JSONObject.NULL || environment == "") &&
            (namespace == null || namespace == JSONObject.NULL || namespace == "") &&
            account?.optString("type") == "plain_text" && (account.opt("text") as? String)?.lowercase() == accountId &&
            version?.optString("type") == "plain_text"
        val text = version?.opt("text") as? String ?: return null
        if (!owned || !Regex("[1-9][0-9]{0,8}").matches(text)) return null
        val found = text.toInt()
        val shards = byName["SHARDS"]
        val shardScript = shards?.opt("script_name"); val shardEnvironment = shards?.opt("environment"); val shardNamespace = shards?.opt("dispatch_namespace")
        val shardsOwned = shards?.optString("type") == "durable_object_namespace" && shards.optString("class_name") == "CloudflareSyncShard" &&
            (shardScript == null || shardScript == JSONObject.NULL || shardScript == "" || shardScript == SCRIPT) &&
            (shardEnvironment == null || shardEnvironment == JSONObject.NULL || shardEnvironment == "") &&
            (shardNamespace == null || shardNamespace == JSONObject.NULL || shardNamespace == "")
        val r2 = byName["R2"]
        val r2Jurisdiction = r2?.opt("jurisdiction")
        val r2Owned = r2?.optString("type") == "r2_bucket" && r2.optString("bucket_name") == r2BucketName(accountId) &&
            (r2Jurisdiction == null || r2Jurisdiction == JSONObject.NULL || r2Jurisdiction == "" || r2Jurisdiction == "default")
        if (bindings.length() == 5 && !r2Owned) return null
        if (if (found >= SHARDED_WORKER_VERSION) bindings.length() != (if (r2 != null) 5 else 4) || !shardsOwned else bindings.length() != 3) return null
        return if (found >= MIN_WORKER_VERSION) OwnedWorker(text, r2 != null) else null
    }

    private data class OwnedWorker(val version: String, val r2: Boolean)
    fun r2BucketName(accountId: String) = "rapier-sync-" + accountId.take(16)

    private fun multipart(metadata: JSONObject): Pair<String, ByteArray> {
        val boundary = "----RapierSyncWorker" + Durable.random()
        val meta = "--$boundary\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n$metadata\r\n"
        val code = "--$boundary\r\nContent-Disposition: form-data; name=\"sync-sqlite-worker.mjs\"; filename=\"sync-sqlite-worker.mjs\"\r\nContent-Type: application/javascript+module\r\n\r\n$WORKER_SOURCE\r\n--$boundary--\r\n"
        return boundary to (meta + code).toByteArray(Charsets.UTF_8)
    }

    fun ensureWorker(bearer: () -> String, exchange: Exchange, create: Boolean = true, requestedAccountId: String? = null,
        check: () -> Unit = {}, apiOrigin: String = SyncPolicy.API_ORIGIN): Result {
        val accounts = listAccounts(bearer, exchange, check, apiOrigin)
        val accountId = chooseAccount(accounts, requestedAccountId)

        val scriptBase = "/client/v4/accounts/$accountId/workers/scripts/$SCRIPT"
        val settingsReply = apiCall(exchange, apiOrigin, bearer(), "GET", "$scriptBase/settings", check = check)
        if (settingsReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant Workers script access.")
        if (settingsReply.status !in setOf(200, 404)) throw Refusal("HTTP", "Cloudflare Workers settings failed (HTTP ${settingsReply.status}).")
        val missingWorker = settingsReply.status == 404
        val existing = if (missingWorker) null else ownedWorkerVersion(envelope(settingsReply, "Worker settings") as? JSONObject, accountId)
        val existingVersion = existing?.version
        if (!missingWorker && existing == null) throw Refusal("AUTHORITY", "An existing rapier-sync Worker is not a compatible Rapier Sync installation; nothing was changed.")
        val current = existingVersion != null && existingVersion.toInt() >= WORKER_VERSION.toInt()
        if (!current && !create) throw Refusal("NOT_CONFIGURED", "The connected Cloudflare sync Worker needs setup before syncing.")

        val subPath = "/client/v4/accounts/$accountId/workers/subdomain"
        var subReply = apiCall(exchange, apiOrigin, bearer(), "GET", subPath, check = check)
        if (subReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant Workers setup access.")
        if (subReply.status !in setOf(200, 404)) throw Refusal("HTTP", "Cloudflare Workers subdomain check failed (HTTP ${subReply.status}).")
        var subdomain = if (subReply.status == 200) (envelope(subReply, "Workers subdomain") as? JSONObject)?.opt("subdomain") as? String else null
        if (subReply.status == 200 && (subdomain.isNullOrBlank() || !SUBDOMAIN.matches(subdomain)))
            throw Refusal("RESPONSE", "Cloudflare returned an unreadable workers.dev subdomain; nothing was changed there.")
        if (subReply.status == 404 && !create) throw Refusal("NOT_CONFIGURED", "The connected Cloudflare Workers subdomain is missing.")

        if (subReply.status == 404) {
            for (candidate in listOf("rapier-${accountId.take(12)}", "rapier-${accountId.take(20)}")) {
                subReply = apiCall(exchange, apiOrigin, bearer(), "PUT", subPath,
                    listOf("Content-Type" to "application/json"), JSONObject().put("subdomain", candidate).toString().toByteArray(Charsets.UTF_8), check)
                if (subReply.status in setOf(200, 201)) {
                    subdomain = (envelope(subReply, "Workers subdomain") as? JSONObject)?.opt("subdomain") as? String
                    if (subdomain.isNullOrBlank() || !SUBDOMAIN.matches(subdomain))
                        throw Refusal("RESPONSE", "Cloudflare returned an unreadable workers.dev subdomain.")
                    break
                }
                if (subReply.status != 409) break
            }
        }
        if (subReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant Workers setup access.")
        if (subdomain.isNullOrBlank() || !SUBDOMAIN.matches(subdomain)) throw Refusal("PROVIDER", "Cloudflare did not confirm a workers.dev subdomain.")
        val cleanSub = subdomain.lowercase()

        if (!current) {
            val metadata = JSONObject()
                .put("main_module", "sync-sqlite-worker.mjs")
                .put("compatibility_date", "2026-10-13")
                .put("bindings", JSONArray(listOf(
                    JSONObject().put("type", "plain_text").put("name", "RAPIER_ACCOUNT_ID").put("text", accountId),
                    JSONObject().put("type", "plain_text").put("name", "RAPIER_SYNC_WORKER_VERSION").put("text", WORKER_VERSION),
                    JSONObject().put("type", "durable_object_namespace").put("name", "FILES").put("class_name", "CloudflareSyncFiles"),
                    JSONObject().put("type", "durable_object_namespace").put("name", "SHARDS").put("class_name", "CloudflareSyncShard"),
                ) + (if (existing?.r2 == true) listOf(JSONObject().put("type", "r2_bucket").put("name", "R2").put("bucket_name", r2BucketName(accountId))) else emptyList())))
            if (existingVersion == null) metadata.put("migrations",
                JSONObject().put("new_tag", "v1").put("new_sqlite_classes", JSONArray(listOf("CloudflareSyncFiles", "CloudflareSyncShard"))))
            else if (existingVersion.toInt() < SHARDED_WORKER_VERSION) metadata.put("migrations",
                JSONObject().put("old_tag", "v1").put("new_tag", "v2").put("new_sqlite_classes", JSONArray(listOf("CloudflareSyncShard"))))
            val (boundary, payload) = multipart(metadata)
            val deployReply = apiCall(exchange, apiOrigin, bearer(), "PUT", scriptBase,
                listOf("Content-Type" to "multipart/form-data; boundary=$boundary"), payload, check)
            if (deployReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant Workers deploy access.")
            if (deployReply.status != 200) throw Refusal("HTTP", "Cloudflare Worker deploy failed (HTTP ${deployReply.status}).")
            envelope(deployReply, "Worker deploy")
        }
        if (create || !current) {
            val routeReply = apiCall(exchange, apiOrigin, bearer(), "POST", "$scriptBase/subdomain",
                listOf("Content-Type" to "application/json"), JSONObject().put("enabled", true).toString().toByteArray(Charsets.UTF_8), check)
            if (routeReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not enable the sync Worker address.")
            if (routeReply.status != 200) throw Refusal("HTTP", "Cloudflare Worker route failed (HTTP ${routeReply.status}).")
            if ((envelope(routeReply, "Worker route") as? JSONObject)?.opt("enabled") != true)
                throw Refusal("RESPONSE", "Cloudflare did not confirm the sync Worker address.")
        }
        return Result(accountId, SCRIPT, cleanSub, "https://$SCRIPT.$cleanSub.workers.dev")
    }
    fun workspaceIdentity(resource: String, bearer: () -> String, exchange: Exchange,
        refreshBearer: ((String) -> String)? = null, check: () -> Unit = {}, minVersion: Int = WORKER_VERSION.toInt()): String {
        if (AccessProtocol.origin(resource) != resource) throw Refusal("AUTHORITY", "Choose the approved Cloudflare Worker.")
        check(); val token = bearer(); check()
        val reply = try { apiCall(exchange, resource, token, "GET", "/health", check = check) }
        catch (error: Refusal) {
            if (error.code != "AUTH" || refreshBearer == null) throw error
            check(); apiCall(exchange, resource, refreshBearer(token), "GET", "/health", check = check)
        }
        if (reply.status == 403) throw Refusal("AUTH", "Your Cloudflare account refused this sign-in.")
        if (reply.status != 200) throw Refusal("AUTHORITY", "The approved Cloudflare workspace was not confirmed.")
        val body = reply.json()
        val id = body.opt("workspaceId") as? String
        val receipt = reply.headers.entries.filter { it.key.equals("X-Rapier-Workspace", true) }
        if (body.opt("ok") != true || body.opt("service") != "rapier-cloudflare-sync" ||
            (body.opt("version") as? String)?.let { Regex("[1-9][0-9]{0,8}").matches(it) && it.toInt() >= WORKER_VERSION.toInt() } != true || body.opt("storage") != "sqlite" ||
            id == null || !WORKSPACE_ID.matches(id) || receipt.size != 1 || receipt.single().value != id)
            throw Refusal("AUTHORITY", "The approved Cloudflare workspace was not confirmed.")
        check()
        return id
    }

    private val DEVICE_KEY_PATTERN = Regex("rpk_[A-Za-z0-9_-]{43}")
    data class DeviceRow(val id: String, val name: String, val createdAt: Long, val lastSeen: Long, val current: Boolean)
    data class MintedDeviceKey(val device: DeviceRow, val deviceKey: String)

    fun isDeviceKey(value: String?): Boolean = value != null && DEVICE_KEY_PATTERN.matches(value)

    private fun cleanDeviceName(raw: String?): String {
        val trimmed = raw.orEmpty().replace(Regex("[\\x00-\\x1f\\x7f-\\x9f]+"), " ").trim().take(64)
        return trimmed.ifEmpty { "Android phone" }
    }

    private fun parseDeviceRow(obj: JSONObject?): DeviceRow {
        if (obj == null) throw Refusal("RESPONSE", "The Cloudflare sync Worker returned an unreadable device row.")
        val id = obj.optString("id", "")
        val name = obj.optString("name", "").trim()
        val createdAt = obj.optLong("createdAt", -1L)
        val lastSeen = obj.optLong("lastSeen", -1L)
        if (!WORKSPACE_ID.matches(id) || name.isEmpty() || name.length > 64 || createdAt < 0L || lastSeen < 0L)
            throw Refusal("RESPONSE", "The Cloudflare sync Worker returned an invalid device record.")
        return DeviceRow(id, name, createdAt, lastSeen, obj.opt("current") == true)
    }

    private fun workerDeviceCall(
        endpoint: String,
        workspaceId: String,
        method: String,
        path: String,
        bearer: () -> String,
        exchange: Exchange,
        body: ByteArray? = null,
        onAuthFailure: ((String) -> String)? = null,
        check: () -> Unit = {},
    ): Reply {
        if (AccessProtocol.origin(endpoint) != endpoint) throw Refusal("AUTHORITY", "An HTTPS Cloudflare Worker origin is required.")
        if (!WORKSPACE_ID.matches(workspaceId)) throw Refusal("AUTHORITY", "A valid Cloudflare workspace ID is required.")
        fun attempt(token: String): Pair<Exchange.Response, ByteArray> {
            check()
            if (token.isEmpty() || token.length > 16384 || token.any { it <= ' ' || it > '~' })
                throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val sink = ByteArrayOutputStream()
            val headers = buildList {
                add("Authorization" to "Bearer $token")
                add("X-Rapier-Workspace" to workspaceId)
                add("Accept" to "application/json")
                if (body != null) add("Content-Type" to "application/json")
            }
            val res = try { exchange.send(Exchange.Request(method, "$endpoint$path", headers, null, body, check), sink, 64L * 1024) }
                catch (e: Refusal) { throw e }
                catch (_: Exception) { throw Refusal("NETWORK", "sync is waiting for a connection. your notes are safe here.") }
            return res to sink.toByteArray()
        }
        val firstToken = bearer()
        var (res, bytes) = attempt(firstToken)
        if (res.status == 401 && onAuthFailure != null && !isDeviceKey(firstToken)) {
            val next = onAuthFailure(firstToken)
            val retried = attempt(next)
            res = retried.first; bytes = retried.second
        }
        check()
        if (res.status == 401 || res.status == 403) throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
        if (res.status == 409) throw Refusal("AUTHORITY", "The Cloudflare sync workspace changed.")
        if (res.status == 429) throw Refusal("DAILY_LIMIT", "cloudflare hit its free daily limit. your notes are safe here and sync resumes after midnight utc.")
        if (res.status >= 500) throw Refusal("SERVER", "your storage is busy and will try again. your notes are safe here.")
        val echoed = res.headers.entries.firstOrNull { it.key.equals("X-Rapier-Workspace", ignoreCase = true) }?.value
        if (echoed != workspaceId) throw Refusal("RESPONSE", "The Cloudflare sync Worker did not confirm its workspace identity.")
        return Reply(res.status, res.headers, bytes)
    }

    fun mintDeviceKey(
        endpoint: String,
        workspaceId: String,
        deviceName: String,
        bearer: () -> String,
        exchange: Exchange,
        onAuthFailure: (String) -> String,
        check: () -> Unit = {},
    ): MintedDeviceKey {
        val payload = JSONObject().put("name", cleanDeviceName(deviceName)).toString().toByteArray(Charsets.UTF_8)
        val reply = workerDeviceCall(endpoint, workspaceId, "POST", "/workspace/devices", bearer, exchange, payload, onAuthFailure, check)
        if (reply.status != 200) throw Refusal("HTTP", "The Cloudflare sync Worker refused device-key setup (HTTP ${reply.status}).")
        val root = reply.json()
        val key = root.optString("deviceKey", "")
        if (!isDeviceKey(key)) throw Refusal("RESPONSE", "The Cloudflare sync Worker returned an invalid device key.")
        val device = parseDeviceRow(root.optJSONObject("device"))
        return MintedDeviceKey(device.copy(current = true), key)
    }

    fun listDevices(
        endpoint: String,
        workspaceId: String,
        bearer: () -> String,
        exchange: Exchange,
        check: () -> Unit = {},
    ): List<DeviceRow> {
        val reply = workerDeviceCall(endpoint, workspaceId, "GET", "/workspace/devices", bearer, exchange, null, null, check)
        if (reply.status != 200) throw Refusal("HTTP", "The Cloudflare sync Worker did not return devices (HTTP ${reply.status}).")
        val arr = reply.json().optJSONArray("devices") ?: throw Refusal("RESPONSE", "The Cloudflare sync Worker returned an unreadable device list.")
        return (0 until arr.length()).map { parseDeviceRow(arr.optJSONObject(it)) }
    }

    fun removeDevice(
        endpoint: String,
        workspaceId: String,
        deviceId: String,
        bearer: () -> String,
        exchange: Exchange,
        check: () -> Unit = {},
    ): Boolean {
        if (!WORKSPACE_ID.matches(deviceId)) throw Refusal("CONFIG", "Choose a valid Cloudflare device ID.")
        val encoded = URLEncoder.encode(deviceId, "UTF-8")
        val reply = workerDeviceCall(endpoint, workspaceId, "DELETE", "/workspace/devices?id=$encoded", bearer, exchange, null, null, check)
        if (reply.status == 404) return false
        if (reply.status != 200) throw Refusal("HTTP", "The Cloudflare sync Worker did not remove the device (HTTP ${reply.status}).")
        return reply.json().opt("removed") == true
    }

    data class R2EnableResult(
        val accountId: String,
        val bucketName: String,
        val scriptName: String,
        val subdomain: String,
        val endpoint: String,
        val r2: Boolean,
    )

    data class StorageStatus(
        val doUsedBytes: Long,
        val doLimitBytes: Long,
        val files: Long,
        val r2Enabled: Boolean,
        val r2GuardOn: Boolean,
        val r2UsedBytes: Long,
        val r2FreeBytes: Long,
        val r2GuardBytes: Long,
        val r2Month: String,
        val r2ClassA: Long,
        val r2GuardClassA: Long,
        val r2FreeClassA: Long,
        val r2ClassB: Long,
        val r2GuardClassB: Long,
        val r2FreeClassB: Long,
    )

    private fun r2ErrorCode(reply: Reply): Int? {
        val root = try { JSONObject(String(reply.bytes, Charsets.UTF_8)) } catch (_: Exception) { return null }
        val errors = root.optJSONArray("errors") ?: return null
        for (i in 0 until errors.length()) {
            val code = errors.optJSONObject(i)?.optInt("code", -1) ?: -1
            if (code > 0) return code
        }
        return null
    }

    fun enableR2(
        bearer: () -> String,
        exchange: Exchange,
        requestedAccountId: String? = null,
        check: () -> Unit = {},
        apiOrigin: String = SyncPolicy.API_ORIGIN,
    ): R2EnableResult {
        val accounts = listAccounts(bearer, exchange, check, apiOrigin)
        val accountId = chooseAccount(accounts, requestedAccountId)
        val scriptBase = "/client/v4/accounts/$accountId/workers/scripts/$SCRIPT"
        val settingsReply = apiCall(exchange, apiOrigin, bearer(), "GET", "$scriptBase/settings", check = check)
        if (settingsReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant Workers script access.")
        if (settingsReply.status == 404) throw Refusal("NOT_CONFIGURED", "The connected Cloudflare sync Worker needs setup. Reconnect before syncing.")
        if (settingsReply.status != 200) throw Refusal("HTTP", "Cloudflare Workers settings failed (HTTP ${settingsReply.status}).")
        val existing = ownedWorkerVersion(envelope(settingsReply, "Worker settings") as? JSONObject, accountId)
            ?: throw Refusal("AUTHORITY", "The existing rapier-sync Worker is not a recognized Rapier setup. No account resources were changed.")

        val subReply = apiCall(exchange, apiOrigin, bearer(), "GET", "/client/v4/accounts/$accountId/workers/subdomain", check = check)
        if (subReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant Workers setup access.")
        if (subReply.status == 404) throw Refusal("NOT_CONFIGURED", "The connected Cloudflare Workers subdomain is missing. Reconnect before syncing.")
        if (subReply.status != 200) throw Refusal("HTTP", "Cloudflare Workers subdomain check failed (HTTP ${subReply.status}).")
        val subdomain = (envelope(subReply, "Workers subdomain") as? JSONObject)?.opt("subdomain") as? String
        if (subdomain.isNullOrBlank() || !SUBDOMAIN.matches(subdomain))
            throw Refusal("RESPONSE", "Cloudflare returned an unreadable workers.dev subdomain.")
        val cleanSub = subdomain.lowercase()

        val bucketName = r2BucketName(accountId)
        val bucketsBase = "/client/v4/accounts/$accountId/r2/buckets"
        val got = apiCall(exchange, apiOrigin, bearer(), "GET", "$bucketsBase/$bucketName", check = check)
        val gotCode = r2ErrorCode(got)
        if (gotCode == 10042) throw Refusal("R2_NOT_ENABLED", "Enable R2 in your Cloudflare dashboard first.")
        if (got.status == 403) throw Refusal("R2_SCOPE_REQUIRED", "Sign in with Cloudflare to allow R2 setup.")
        if (got.status == 404 || gotCode == 10006) {
            val payload = JSONObject().put("name", bucketName).put("storageClass", "Standard").toString().toByteArray(Charsets.UTF_8)
            val made = apiCall(exchange, apiOrigin, bearer(), "POST", bucketsBase, listOf("Content-Type" to "application/json"), payload, check)
            val madeCode = r2ErrorCode(made)
            if (madeCode == 10042) throw Refusal("R2_NOT_ENABLED", "Enable R2 in your Cloudflare dashboard first.")
            if (made.status == 403) throw Refusal("R2_SCOPE_REQUIRED", "Sign in with Cloudflare to allow R2 setup.")
            if (made.status != 409 && madeCode != 10004) {
                if (made.status !in setOf(200, 201)) throw Refusal("HTTP", "Cloudflare R2 bucket setup failed (HTTP ${made.status}).")
                envelope(made, "R2 bucket")
            }
        } else if (got.status != 200) {
            throw Refusal("HTTP", "Cloudflare R2 bucket lookup failed (HTTP ${got.status}).")
        } else {
            envelope(got, "R2 bucket")
        }

        if (!existing.r2) {
            val found = existing.version.toInt()
            val metadata = JSONObject()
                .put("main_module", "sync-sqlite-worker.mjs")
                .put("compatibility_date", "2026-10-13")
                .put("bindings", JSONArray(listOf(
                    JSONObject().put("type", "plain_text").put("name", "RAPIER_ACCOUNT_ID").put("text", accountId),
                    JSONObject().put("type", "plain_text").put("name", "RAPIER_SYNC_WORKER_VERSION").put("text", WORKER_VERSION),
                    JSONObject().put("type", "durable_object_namespace").put("name", "FILES").put("class_name", "CloudflareSyncFiles"),
                    JSONObject().put("type", "durable_object_namespace").put("name", "SHARDS").put("class_name", "CloudflareSyncShard"),
                    JSONObject().put("type", "r2_bucket").put("name", "R2").put("bucket_name", bucketName),
                )))
            if (found < SHARDED_WORKER_VERSION) {
                metadata.put("migrations",
                    JSONObject().put("old_tag", "v1").put("new_tag", "v2").put("new_sqlite_classes", JSONArray(listOf("CloudflareSyncShard"))))
            }
            val (boundary, payload) = multipart(metadata)
            val deployReply = apiCall(exchange, apiOrigin, bearer(), "PUT", scriptBase,
                listOf("Content-Type" to "multipart/form-data; boundary=$boundary"), payload, check)
            if (deployReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not grant Workers deploy access.")
            if (deployReply.status != 200) throw Refusal("HTTP", "Cloudflare Worker deploy failed (HTTP ${deployReply.status}).")
            envelope(deployReply, "Worker deploy")
        }
        val routeReply = apiCall(exchange, apiOrigin, bearer(), "POST", "$scriptBase/subdomain",
            listOf("Content-Type" to "application/json"), JSONObject().put("enabled", true).toString().toByteArray(Charsets.UTF_8), check)
        if (routeReply.status == 403) throw Refusal("SCOPE", "Cloudflare did not enable the sync Worker address.")
        if (routeReply.status != 200) throw Refusal("HTTP", "Cloudflare Worker route failed (HTTP ${routeReply.status}).")
        if ((envelope(routeReply, "Worker route") as? JSONObject)?.opt("enabled") != true)
            throw Refusal("RESPONSE", "Cloudflare did not confirm the sync Worker address.")
        return R2EnableResult(accountId, bucketName, SCRIPT, cleanSub, "https://$SCRIPT.$cleanSub.workers.dev", true)
    }

    private fun parseStorageStatus(obj: JSONObject): StorageStatus {
        fun nonNegLong(key: String): Long {
            val v = obj.opt(key) as? Number ?: throw Refusal("RESPONSE", "The Cloudflare sync Worker returned unreadable storage status.")
            val n = v.toLong()
            if (n < 0L) throw Refusal("RESPONSE", "The Cloudflare sync Worker returned unreadable storage status.")
            return n
        }
        val r2Enabled = obj.opt("r2Enabled") as? Boolean
            ?: throw Refusal("RESPONSE", "The Cloudflare sync Worker returned unreadable storage status.")
        val r2GuardOn = obj.opt("r2GuardOn") as? Boolean
            ?: throw Refusal("RESPONSE", "The Cloudflare sync Worker returned unreadable storage status.")
        val doLimit = nonNegLong("doLimitBytes")
        if (doLimit <= 0L) throw Refusal("RESPONSE", "The Cloudflare sync Worker returned unreadable storage status.")
        val month = obj.optString("r2Month", "").trim()
        return StorageStatus(
            doUsedBytes = nonNegLong("doUsedBytes"),
            doLimitBytes = doLimit,
            files = nonNegLong("files"),
            r2Enabled = r2Enabled,
            r2GuardOn = r2GuardOn,
            r2UsedBytes = nonNegLong("r2UsedBytes"),
            r2FreeBytes = nonNegLong("r2FreeBytes"),
            r2GuardBytes = nonNegLong("r2GuardBytes"),
            r2Month = month,
            r2ClassA = nonNegLong("r2ClassA"),
            r2GuardClassA = nonNegLong("r2GuardClassA"),
            r2FreeClassA = nonNegLong("r2FreeClassA"),
            r2ClassB = nonNegLong("r2ClassB"),
            r2GuardClassB = nonNegLong("r2GuardClassB"),
            r2FreeClassB = nonNegLong("r2FreeClassB"),
        )
    }

    fun storageStatus(
        endpoint: String,
        workspaceId: String,
        bearer: () -> String,
        exchange: Exchange,
        check: () -> Unit = {},
    ): StorageStatus {
        val reply = workerDeviceCall(endpoint, workspaceId, "GET", "/workspace/storage", bearer, exchange, null, null, check)
        if (reply.status != 200) throw Refusal("HTTP", "The Cloudflare sync Worker did not return storage status (HTTP ${reply.status}).")
        return parseStorageStatus(reply.json())
    }

    fun configureStorage(
        endpoint: String,
        workspaceId: String,
        guardOn: Boolean,
        bearer: () -> String,
        exchange: Exchange,
        check: () -> Unit = {},
    ): StorageStatus {
        val payload = JSONObject().put("guardOn", guardOn).toString().toByteArray(Charsets.UTF_8)
        val reply = workerDeviceCall(endpoint, workspaceId, "PUT", "/workspace/storage", bearer, exchange, payload, null, check)
        if (reply.status != 200) throw Refusal("HTTP", "The Cloudflare sync Worker did not update R2 limit (HTTP ${reply.status}).")
        return parseStorageStatus(reply.json())
    }

}

class CloudflarePlainStore(private val resource: String, folderName: String, private val workspaceId: String,
    private val bearer: () -> String, private val exchange: Exchange,
    private val refreshBearer: ((String) -> String)? = null, private val cache: Cache? = null) : PlainStore {
    companion object {
        const val FILE_BYTES = 16L * 1024 * 1024
        const val SOURCE_BYTES = 2L * 1024 * 1024
        const val FILES = 10000
        private const val PAGES = 1000
        private const val PAGE_FILES = 1000
        private const val CHANGES = 16384
        private const val CACHE_BYTES = 16 * 1024 * 1024
        private const val MAX_SEQUENCE = 9007199254740991L
        private val ETAG = Regex("\"[^\"\\x00-\\x1f]{1,200}\"")
        private val allowance = java.util.concurrent.ConcurrentHashMap<String, Long>()
        private fun nextUtcDay(now: Long): Long = (now / 86_400_000L + 1) * 86_400_000L
        private fun dailyAllowance(body: ByteArray): Boolean {
            val text = String(body, Charsets.UTF_8)
            return text.contains("daily_allowance_reached") || Regex("error code: 1027\\b").containsMatchIn(text)
        }
        private fun sourceName(area: String, name: String) = area == "notes" && Regex(".*\\.(md|markdown|json)", RegexOption.IGNORE_CASE).matches(name) ||
            (area == ".rapier/history" || area == ".rapier/removed") && !name.startsWith("media--") && (name.endsWith(".md", true) || name.endsWith(".markdown", true))
    }
    data class Cache(val file: File, val destination: String, val marker: String, val durability: FileDurability = Durable.JVM)
    private data class Listed(val path: String, val size: Long, val revision: String)
    private data class Snapshot(val sequence: Long, val files: Map<String, Listed>)
    private val rootPrefix = plainFolder(folderName).joinToString("/") + "/"
    private val lifecycle = Any()
    private var epoch = 0L; private var paused = false; private var closed = false
    private val parent = ThreadLocal<(() -> Unit)?>()
    private val poll = PlainPoll { refresh() }
    @Volatile private var accepted: Snapshot? = null
    @Volatile private var rows: List<Pair<String, PlainFile>> = emptyList()
    @Volatile private var markerProof: Pair<String, Long>? = null
    init {
        require(AccessProtocol.origin(resource) == resource && CloudflareSetup.WORKSPACE_ID.matches(workspaceId))
        cache?.let { require(SyncPolicy.opaqueId.matches(it.destination) && SyncPolicy.opaqueId.matches(it.marker)) }
        accepted = readCache()
    }

    override fun pause() { synchronized(lifecycle) { paused = true; epoch++ }; exchange.abort() }
    override fun resume() = synchronized(lifecycle) { if (closed) stopped(); paused = false }
    override fun close() { synchronized(lifecycle) { closed = true }; pause() }
    override fun beginPoll() = poll.begin()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T {
        val previous = parent.get(); val check = { previous?.invoke(); admission() }; check(); parent.set(check)
        return try { action().also { check() } } finally { if (previous == null) parent.remove() else parent.set(previous) }
    }
    private fun stopped(): Nothing = throw Refusal("PAUSED", "Cloudflare Sync is paused.")
    private fun protocol(): Nothing = throw Refusal("RESPONSE", "The complete Cloudflare Worker answer was not confirmed.")
    private fun admitted(): () -> Unit = synchronized(lifecycle) {
        val at = epoch; val outer = parent.get()
        val check = { outer?.invoke(); synchronized(lifecycle) { if (closed || paused || at != epoch) stopped() } }
        check(); check
    }
    private class Answer(val status: Int, val headers: Map<String, String>, val bytes: ByteArray) {
        fun header(name: String): String? = headers.entries.firstOrNull { it.key.equals(name, true) }?.value
    }
    private fun <T> run(action: (() -> Unit) -> T): T {
        val check = admitted()
        return action(check).also { check() }
    }
    private fun request(check: () -> Unit, method: String, query: String, headers: List<Pair<String, String>> = emptyList(),
        body: ByteArray? = null, max: Long = FILE_BYTES): Answer {
        check()
        allowance[resource]?.let { until ->
            if (System.currentTimeMillis() < until) throw Refusal("DAILY_LIMIT", "Your Cloudflare Worker reached today's free limit; notes are kept.")
            allowance.remove(resource, until)
        }
        if (method !in setOf("GET", "HEAD", "PUT", "DELETE") || headers.any { it.first !in setOf("Content-Type", "If-Match", "If-None-Match") })
            throw Refusal("AUTHORITY", "The Cloudflare sync request is outside the sync contract.")
        val timer = Executors.newSingleThreadScheduledExecutor(); val deadline = timer.schedule({ exchange.abort() }, 30, TimeUnit.SECONDS)
        try {
            val sink = ByteArrayOutputStream()
            fun send(token: String): Exchange.Response {
                check()
                if (token.isEmpty() || token.length > 32768 || token.any { it <= ' ' || it > '~' })
                    throw Refusal("AUTH", "Sign in to Cloudflare again.")
                sink.reset()
                val response = try { exchange.send(Exchange.Request(method, "$resource/workspace/files?$query",
                    listOf("Authorization" to "Bearer $token", "X-Rapier-Workspace" to workspaceId, "User-Agent" to "Rapier-Sync-Android/${BuildConfig.VERSION_NAME}") + headers, null, body, check), sink, max) }
                    catch (e: Refusal) { throw e } catch (_: Exception) { throw Refusal("NETWORK", "Cloudflare did not confirm the request; files are kept.") }
                check()
                val identity = response.headers.entries.filter { it.key.equals("X-Rapier-Workspace", true) }
                if (!(identity.isEmpty() && response.status in setOf(401, 403)) &&
                    (identity.size != 1 || identity.single().value != workspaceId))
                    throw Refusal("AUTHORITY", "The Cloudflare workspace changed; local files are kept.")
                return response
            }
            val token = bearer(); check()
            var response = send(token)
            if (response.status == 401 && refreshBearer != null) {
                check()
                response = send(refreshBearer.invoke(token))
            }
            check()
            val answer = Answer(response.status, response.headers, sink.toByteArray())
            if (answer.status in 300..399) throw Refusal("REDIRECT", "The Cloudflare Worker redirected; nothing was sent there.")
            if (answer.header("Content-Encoding")?.let { !it.equals("identity", true) } == true || answer.header("Content-Range") != null || answer.bytes.size > max) protocol()
            if (answer.status == 401) throw Refusal("AUTH", "Sign in to Cloudflare again.")
            if (answer.status == 403) throw Refusal("AUTH", "Your Cloudflare account refused this sign-in.")
            if (answer.status == 429) {
                if (!dailyAllowance(answer.bytes)) throw Refusal("RATE", "Your Cloudflare Worker is busy for now; notes are kept.")
                val now = System.currentTimeMillis()
                val wait = answer.header("Retry-After")?.trim()?.toDoubleOrNull()?.let { now + Math.ceil(it * 1000).toLong() }
                allowance[resource] = wait?.takeIf { it > now } ?: nextUtcDay(now)
                throw Refusal("DAILY_LIMIT", "Your Cloudflare Worker reached today's free limit; notes are kept.")
            }
            if (answer.status == 507) throw Refusal("QUOTA", "Your Cloudflare storage reached its allowance; the note is kept.")
            if (answer.status >= 500) throw Refusal("SERVER", "Your Cloudflare Worker is not answering for now; notes are kept.")
            return answer
        } finally { deadline.cancel(false); timer.shutdownNow() }
    }
    private fun prefix(area: String) = when (area) {
        "notes" -> rootPrefix; "attachments" -> "${rootPrefix}attachments/"; "audio" -> "${rootPrefix}audio/"
        ".rapier-settings" -> "${rootPrefix}.rapier-settings/"
        ".rapier/history" -> "${rootPrefix}.rapier/history/"; ".rapier/removed" -> "${rootPrefix}.rapier/removed/"
        else -> throw Refusal("AUTHORITY", "Sync keeps notes, attachments and recordings only.")
    }
    private fun path(area: String, name: String): String {
        if (area == "notes" && name == SyncProtocol.PLAIN_MARKER) return rootPrefix + name
        try { SyncProtocol.plainName(area, name) } catch (_: ProtocolRefusal) { throw Refusal("AUTHORITY", "Choose a valid note, attachment or recording name.") }
        return prefix(area) + name
    }
    private fun query(vararg pairs: Pair<String, String>) = pairs.joinToString("&") { (k, v) -> k + "=" + URLEncoder.encode(v, "UTF-8") }
    private fun etag(value: String?): String = value?.trim()?.takeIf { ETAG.matches(it) } ?: throw Refusal("RESPONSE", "Your Cloudflare Worker gave no ETag; the file cannot be changed safely.")
    private fun unconfirmed(status: Int): Nothing = throw Refusal(if (status == 507) "QUOTA" else "HTTP", "Your Cloudflare Worker did not confirm the change (HTTP $status); the note is kept.")

    private fun tooLarge(path: String): Nothing = throw Refusal("TOO_LARGE",
        "The Cloudflare file " + path.removePrefix(rootPrefix) + " exceeds its allowance; the exact local file is kept.")
    private fun number(value: Any?): Long {
        val result = when (value) { is Int -> value.toLong(); is Long -> value; else -> protocol() }
        if (result !in 0..MAX_SEQUENCE) protocol()
        return result
    }
    private fun sequence(answer: Answer): Long {
        val values = answer.headers.entries.filter { it.key.equals("X-Rapier-Sequence", true) }
        if (values.size != 1 || !Regex("0|[1-9][0-9]*").matches(values.single().value)) protocol()
        return values.single().value.toLongOrNull()?.takeIf { it in 0..MAX_SEQUENCE } ?: protocol()
    }
    private fun listedPath(value: String): String {
        if (!value.startsWith(rootPrefix)) throw Refusal("AUTHORITY", "The listing names a file outside the chosen folder.")
        val parts = value.split('/')
        if (value.toByteArray(Charsets.UTF_8).size > 1024 || parts.any { it.isEmpty() || it == "." || it == ".." ||
            it.codePointCount(0, it.length) > 255 || it.any { char -> char == '\\' || char < ' ' || char == '\u007f' } }) protocol()
        var at = 0
        while (at < value.length) {
            val char = value[at++]
            if (Character.isHighSurrogate(char)) {
                if (at == value.length || !Character.isLowSurrogate(value[at++])) protocol()
            } else if (Character.isLowSurrogate(char)) protocol()
        }
        if (value == rootPrefix) protocol()
        return value
    }
    private fun listed(path: String, size: Long, revision: String): Listed {
        listedPath(path)
        val parts = path.split('/')
        val mediaLeaf = parts.size >= 4 && parts[parts.size - 3] == ".rapier" && parts[parts.size - 2] == "history" && parts.last().startsWith("media--")
        val source = !mediaLeaf && Regex(".*\\.(md|markdown|json)", RegexOption.IGNORE_CASE).matches(parts.last()) &&
            parts.getOrNull(parts.size - 2) !in setOf("attachments", "audio", ".rapier-settings")
        if (size < 0) protocol()
        if (size > if (source) SOURCE_BYTES else FILE_BYTES) tooLarge(path)
        return Listed(path, size, etag(revision))
    }
    private fun visible(files: Map<String, Listed>): List<Pair<String, PlainFile>> = files.values.mapNotNull { row ->
        val relative = row.path.removePrefix(rootPrefix)
        val area = when {
            relative.startsWith("attachments/") -> "attachments"; relative.startsWith("audio/") -> "audio"
            relative.startsWith(".rapier-settings/") -> ".rapier-settings"
            relative.startsWith(".rapier/history/") -> ".rapier/history"; relative.startsWith(".rapier/removed/") -> ".rapier/removed"
            else -> "notes"
        }
        val name = if (area == "notes") relative else relative.removePrefix("$area/")
        if (name.isEmpty() || name.contains('/')) return@mapNotNull null
        if (!(area == "notes" && name == SyncProtocol.PLAIN_MARKER))
            try { SyncProtocol.plainName(area, name) } catch (_: ProtocolRefusal) { return@mapNotNull null }
        area to PlainFile(name, row.revision, row.size)
    }
    private fun cacheFailure(): Nothing = throw Refusal("STORAGE", "The retained Cloudflare listing could not be read; files are kept.")
    private fun readCache(): Snapshot? {
        val kept = cache ?: return null
        val attributes = try { Files.readAttributes(kept.file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS) }
            catch (_: NoSuchFileException) { return null }
            catch (_: Exception) { cacheFailure() }
        try {
            if (!attributes.isRegularFile || attributes.size() !in 32..CACHE_BYTES.toLong()) cacheFailure()
            val sealed = kept.file.readBytes()
            if (sealed.size !in 32..CACHE_BYTES) cacheFailure()
            val bytes = sealed.copyOfRange(0, sealed.size - 32)
            if (!MessageDigest.isEqual(sealed.copyOfRange(sealed.size - 32, sealed.size), MessageDigest.getInstance("SHA-256").digest(bytes))) cacheFailure()
            return DataInputStream(ByteArrayInputStream(bytes)).use { input ->
                if (input.readInt() != 1) cacheFailure()
                val destination = input.readUTF(); val marker = input.readUTF(); val endpoint = input.readUTF()
                val workspace = input.readUTF(); val prefix = input.readUTF()
                if (destination != kept.destination || marker != kept.marker || endpoint != resource || workspace != workspaceId || prefix != rootPrefix)
                    throw Refusal("AUTHORITY", "The retained Cloudflare listing belongs to another approved folder.")
                val seq = input.readLong(); val count = input.readInt()
                if (seq !in 0..MAX_SEQUENCE || count !in 0..FILES) cacheFailure()
                val files = LinkedHashMap<String, Listed>()
                repeat(count) {
                    val row = listed(input.readUTF(), input.readLong(), input.readUTF())
                    if (files.put(row.path, row) != null) cacheFailure()
                }
                if (input.read() != -1) cacheFailure()
                Snapshot(seq, files)
            }
        } catch (error: Refusal) { throw error } catch (_: Exception) { cacheFailure() }
    }
    override fun markers(): List<PlainRead> {
        val found = listOfNotNull(get("notes", SyncProtocol.PLAIN_MARKER))
        cache?.let { kept ->
            PlainMarkers.check(object : PlainStore by this@CloudflarePlainStore {
                override fun markers(): List<PlainRead> = found
            }, kept.marker)
            markerProof = found.single().let { it.rev to it.bytes.size.toLong() }
        }
        return found
    }
    private fun admitMarker(snapshot: Snapshot) {
        if (cache == null) return
        val listed = snapshot.files[rootPrefix + SyncProtocol.PLAIN_MARKER]?.let { it.revision to it.size }
        if (listed != markerProof) markers()
        if (listed == null || listed != markerProof)
            throw Refusal("AUTHORITY", "The connected storage changed. The original files are kept.")
    }
    private fun retain(snapshot: Snapshot, check: () -> Unit) {
        check()
        admitMarker(snapshot)
        check()
        cache?.takeIf { snapshot != accepted }?.let { kept ->
            if (!Files.isDirectory(kept.file.parentFile.toPath(), LinkOption.NOFOLLOW_LINKS)) cacheFailure()
            val bytes = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { output ->
                output.writeInt(1); output.writeUTF(kept.destination); output.writeUTF(kept.marker)
                output.writeUTF(resource); output.writeUTF(workspaceId); output.writeUTF(rootPrefix)
                output.writeLong(snapshot.sequence); output.writeInt(snapshot.files.size)
                for (row in snapshot.files.values) { output.writeUTF(row.path); output.writeLong(row.size); output.writeUTF(row.revision) }
            } }.toByteArray()
            if (bytes.size > CACHE_BYTES - 32) cacheFailure()
            check()
            try { kept.durability.write(kept.file, bytes + MessageDigest.getInstance("SHA-256").digest(bytes)) }
            catch (_: Exception) { cacheFailure() }
            if (readCache() != snapshot) cacheFailure()
        }
        check()
        accepted = snapshot
        rows = visible(snapshot.files)
    }

    private fun refresh() = run { check ->
        if (cache != null && markerProof == null) markers()
        val prior = accepted
        var since = prior?.sequence
        var rescanned = false
        pass@ while (true) {
            val staged = if (since == null) LinkedHashMap<String, Listed>() else LinkedHashMap(prior!!.files)
            val seen = HashSet<String>(); val cursors = HashSet<String>()
            var cursor: String? = null; var pageSequence: Long? = null; var changes = 0
            for (pages in 0 until PAGES) {
                val parameters = listOf("prefix" to rootPrefix) + listOfNotNull(since?.let { "since" to it.toString() }, cursor?.let { "cursor" to it })
                val answer = request(check, "GET", query(*parameters.toTypedArray()), max = 4L * 1024 * 1024)
                if (answer.status == 410 && since != null && !rescanned) { since = null; rescanned = true; continue@pass }
                if (answer.status == 409) throw Refusal("RESPONSE", "The Cloudflare listing changed during this pass; the accepted listing is kept.")
                if (answer.status == 400) {
                    if (AccessProtocol.json(answer.bytes, 4096).opt("error") == "invalid_sequence")
                        throw Refusal("AUTHORITY", "The retained sequence no longer matches this Cloudflare workspace; local files are kept.")
                    throw Refusal("RESPONSE", "The Cloudflare cursor was refused; the accepted listing is kept.")
                }
                if (answer.status == 204) {
                    if (since == null || cursor != null || answer.bytes.isNotEmpty()) protocol()
                    val after = sequence(answer)
                    if (after < since) protocol()
                    retain(Snapshot(after, LinkedHashMap(prior!!.files)), check)
                    return@run
                }
                if (answer.status != 200) unconfirmed(answer.status)
                val page = AccessProtocol.json(answer.bytes, 4L * 1024 * 1024)
                val after = number(page.opt("seq")); val complete = page.opt("complete") as? Boolean ?: protocol()
                if (pageSequence != null && pageSequence != after || since != null && after < since) protocol()
                pageSequence = after
                if (answer.headers.keys.any { it.equals("X-Rapier-Sequence", true) } && sequence(answer) != after) protocol()
                val files = page.optJSONArray("files") ?: protocol()
                if (files.length() > PAGE_FILES) protocol()
                for (i in 0 until files.length()) {
                    val row = files.optJSONObject(i) ?: protocol()
                    val path = listedPath(row.opt("path") as? String ?: protocol())
                    if (since == null && !seen.add(path)) protocol()
                    if (since != null && ++changes > CHANGES) protocol()
                    if (row.has("deleted")) {
                        if (since == null || row.opt("deleted") != true || row.keys().asSequence().toSet() != setOf("path", "deleted")) protocol()
                        staged.remove(path)
                    } else {
                        if (row.keys().asSequence().toSet() != setOf("path", "bytes", "etag")) protocol()
                        val size = number(row.opt("bytes")); val tag = row.opt("etag") as? String ?: protocol()
                        staged[path] = listed(path, size, "\"" + tag + "\"")
                        if (staged.size > FILES) tooLarge(path)
                    }
                }
                if (complete) {
                    if (page.has("cursor")) protocol()
                    retain(Snapshot(after, staged), check)
                    return@run
                }
                val next = page.opt("cursor") as? String ?: protocol()
                if (files.length() == 0 || next.isEmpty() || next.length > 4096 || !cursors.add(next)) protocol()
                cursor = next
            }
            protocol()
        }
    }

    override fun connect() = run { check ->
        if (CloudflareSetup.workspaceIdentity(resource, bearer, exchange, refreshBearer, check) != workspaceId)
            throw Refusal("AUTHORITY", "The Cloudflare workspace changed; local files are kept.")
        poll.begin(); poll.read()
    }
    override fun list(area: String): List<PlainFile> { prefix(area); poll.read(); return rows.filter { it.first == area && it.second.name != SyncProtocol.PLAIN_MARKER }.map { it.second } }
    override fun markerRows(): List<PlainFile> { poll.read(); return rows.filter { it.first == "notes" && it.second.name == SyncProtocol.PLAIN_MARKER }.map { it.second } }

    override fun get(area: String, name: String): PlainRead? {
        val path = path(area, name); val max = if (sourceName(area, name)) SOURCE_BYTES else FILE_BYTES
        return run { check ->
            val answer = try { request(check, "GET", query("path" to path), max = max) }
                catch (error: Refusal) { if (error.code in setOf("SIZE", "TOO_LARGE")) tooLarge(path); throw error }
            if (answer.status == 413) tooLarge(path)
            if (answer.status == 404) null else {
                if (answer.status != 200) unconfirmed(answer.status)
                PlainRead(answer.bytes, etag(answer.header("ETag")))
            }
        }
    }

    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String =
        putAndRead(area, name, bytes, condition, beforeWrite).first

    override fun putAndRead(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): Pair<String, PlainRead?> {
        val sourceFile = sourceName(area, name)
        val path = path(area, name); val max = if (sourceFile) SOURCE_BYTES else FILE_BYTES
        if (bytes.size > max) tooLarge(path)
        val exact = bytes.copyOf()
        val written = when (condition) { PlainCondition.IfAbsent -> "If-None-Match" to "*"; is PlainCondition.IfRev -> "If-Match" to etag(condition.rev) }
        return run { check ->
            val type = "Content-Type" to when {
                !sourceFile -> "application/octet-stream"
                name.endsWith(".json", true) -> "application/json; charset=utf-8"
                else -> "text/markdown; charset=utf-8"
            }
            beforeWrite()
            val answer = request(check, "PUT", query("path" to path), listOf(type, written), exact, 4096)
            if (answer.status == 413) tooLarge(path)
            if (answer.status == 412) throw PlainConflict()
            if (answer.status != 200) unconfirmed(answer.status)
            val revision = etag(answer.header("ETag"))
            val readback = request(check, "GET", query("path" to path), listOf("If-Match" to revision), max = max)
            if (readback.status != 200 || etag(readback.header("ETag")) != revision || !readback.bytes.contentEquals(exact))
                throw Refusal("VERIFY", "The Cloudflare Worker readback did not match; local files are kept.")
            revision to PlainRead(readback.bytes, revision)
        }
    }

    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        val path = path(area, name)
        val expected = etag(ifRev)
        return run { check ->
            beforeWrite()
            val answer = request(check, "DELETE", query("path" to path), listOf("If-Match" to expected), max = 4096)
            when (answer.status) {
                204 -> true
                404 -> false
                412 -> throw PlainConflict()
                else -> unconfirmed(answer.status)
            }
        }
    }
}
