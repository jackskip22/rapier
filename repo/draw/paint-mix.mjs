// SPDX-License-Identifier: AGPL-3.0-only
import {
	MIX_CHANNELS,
	MIX_GRAY,
	MIX_STRENGTH,
	MIX_KEEP,
	MIX_DARKEN,
	MIX_CANCEL,
	MIX_CANCEL_TOP,
	MIX_OPPOSED_FROM,
	MIX_OPPOSED_TO,
	MIX_OPPOSED_MIN,
	MIX_WHEEL,
	MIX_HUE_RAD,
	MIX_WHEEL_RAD,
	MIX_RESCUE_FROM,
	MIX_RESCUE_TO,
	MIX_RESCUE_VALUE,
	MIX_RESCUE_NEUTRAL,
	MIX_COMPLEMENT_FROM,
	MIX_COMPLEMENT_TO,
	MIX_COMPLEMENT_KEEP,
	MIX_LIGHT_FROM,
	MIX_LIGHT_TO,
	hueToWheel,
	wheelToHue,
	linearToOklab,
	oklabToLinear,
	mixState,
	mixLab,
	mixColor,
	mixRescue,
	mixLinear,
	linearToHex,
} from './water-color.mjs';

export {
	MIX_CHANNELS,
	MIX_STRENGTH,
	MIX_KEEP,
	MIX_DARKEN,
	MIX_CANCEL,
	MIX_CANCEL_TOP,
	MIX_OPPOSED_FROM,
	MIX_OPPOSED_TO,
	MIX_OPPOSED_MIN,
	MIX_WHEEL,
	MIX_RESCUE_FROM,
	MIX_RESCUE_TO,
	MIX_RESCUE_VALUE,
	MIX_RESCUE_NEUTRAL,
	hueToWheel,
	wheelToHue,
	linearToOklab,
	oklabToLinear,
	mixState,
	mixLab,
	mixColor,
	mixRescue,
	mixLinear,
	linearToHex,
};

const TAU = Math.PI * 2;
const wgslArray = (name, values) => `const ${name} = array<f32, ${values.length}>(${values.map(v => v.toFixed(9)).join(', ')});`;
export const PAINT_MIX_WGSL = `
${wgslArray('MIX_HUE', MIX_HUE_RAD)}
${wgslArray('MIX_WHEEL', MIX_WHEEL_RAD)}
const MIX_TAU = ${TAU.toFixed(9)};
fn mixWrap(x: f32, lo: f32) -> f32 { let y = x - lo; return y - floor(y / MIX_TAU) * MIX_TAU + lo; }
fn mixHueToWheel(h0: f32) -> f32 {
	let h = mixWrap(h0, MIX_HUE[0]); var i = 1u;
	loop { if (i >= ${MIX_HUE_RAD.length - 1}u || h <= MIX_HUE[i]) { break; } i++; }
	return MIX_WHEEL[i - 1u] + (MIX_WHEEL[i] - MIX_WHEEL[i - 1u]) * (h - MIX_HUE[i - 1u]) / (MIX_HUE[i] - MIX_HUE[i - 1u]);
}
fn mixWheelToHue(w0: f32) -> f32 {
	let w = mixWrap(w0, MIX_WHEEL[0]); var i = 1u;
	loop { if (i >= ${MIX_HUE_RAD.length - 1}u || w <= MIX_WHEEL[i]) { break; } i++; }
	return MIX_HUE[i - 1u] + (MIX_HUE[i] - MIX_HUE[i - 1u]) * (w - MIX_WHEEL[i - 1u]) / (MIX_WHEEL[i] - MIX_WHEEL[i - 1u]);
}
fn mixOklab(c0: vec3f) -> vec3f {
	let c = clamp(c0, vec3f(0.0), vec3f(1.0));
	let lms = vec3f(dot(c, vec3f(0.4122214708, 0.5363325363, 0.0514459929)), dot(c, vec3f(0.2119034982, 0.6806995451, 0.1073969566)), dot(c, vec3f(0.0883024619, 0.2817188376, 0.6299787005)));
	let q = sign(lms) * pow(abs(lms), vec3f(1.0 / 3.0));
	return vec3f(dot(q, vec3f(0.2104542553, 0.793617785, -0.0040720468)), dot(q, vec3f(1.9779984951, -2.428592205, 0.4505937099)), dot(q, vec3f(0.0259040371, 0.7827717662, -0.808675766)));
}
fn mixLinearOf(L: f32, a: f32, b: f32) -> vec3f {
	let l = L + 0.3963377774 * a + 0.2158037573 * b; let m = L - 0.1055613458 * a - 0.0638541728 * b; let s = L - 0.0894841775 * a - 1.291485548 * b;
	let q = vec3f(l * l * l, m * m * m, s * s * s);
	return vec3f(dot(q, vec3f(4.0767416621, -3.3077115913, 0.2309699292)), dot(q, vec3f(-1.2684380046, 2.6097574011, -0.3413193965)), dot(q, vec3f(-0.0041960863, -0.7034186147, 1.707614701)));
}
struct MixState { a: vec4f, b: vec4f };
fn mixState(c: vec3f) -> MixState { return mixStateWeighted(c, 1.0); }
fn mixStateWeighted(c: vec3f, weight: f32) -> MixState {
	let o = mixOklab(c); var C = length(o.yz); if (C < ${MIX_GRAY}) { C = 0.0; } let s = exp(-${MIX_STRENGTH.toFixed(9)} * o.x);
	var w = 0.0; if (C > 0.0) { w = mixHueToWheel(atan2(o.z, o.y)); }
	let sc = s * C;
	return MixState(weight * vec4f(1.0, o.x, s, sc * cos(w)), weight * vec4f(sc * sin(w), sc, sc * cos(2.0 * w), sc * sin(2.0 * w)));
}
fn mixOpposition(z: MixState) -> f32 {
	let sc = z.b.y; if (!(sc > 0.0)) { return 1.0; }
	let m1 = vec2f(z.a.w, z.b.x) / sc; let m2 = z.b.zw / sc;
	let a = 1.0 - dot(m1, m1); let b = 1.0 - dot(m2, m2);
	if (a < ${MIX_OPPOSED_MIN}) { return 1.0; }
	let c = clamp(b / (2.0 * a) - 1.0, -1.0, 1.0);
	return 1.0 + (c - 1.0) * smoothstep(${MIX_OPPOSED_MIN}, ${4 * MIX_OPPOSED_MIN}, a);
}
fn mixInGamut(c: vec3f) -> bool { return all(c >= vec3f(-1e-5)) && all(c <= vec3f(1.0 + 1e-5)); }
fn mixLab(z: MixState) -> vec3f {
	let s = z.a.z; var L = 0.0; if (z.a.x > 0.0) { L = z.a.y / z.a.x; } var C = 0.0; var h = 0.0;
	if (s > 0.0) {
		let vx = z.a.w / s; let vy = z.b.x / s; let mean = z.b.y / s;
		let v = length(vec2f(vx, vy));
		if (mean > 1e-9) {
			let rho = min(1.0, v / mean);
			C = mean * pow(rho, ${MIX_KEEP.toFixed(9)}) * smoothstep(${MIX_CANCEL.toFixed(9)}, ${MIX_CANCEL_TOP.toFixed(9)}, rho);
			L -= ${MIX_DARKEN.toFixed(9)} * max(0.0, mean - v);
			h = mixWheelToHue(atan2(vy, vx));
		}
	}
	return vec3f(clamp(L, 0.0, 1.0), C * cos(h), C * sin(h));
}
fn mixGamut(o: vec3f) -> vec3f {
	var rgb = mixLinearOf(o.x, o.y, o.z);
	if (!mixInGamut(rgb)) {
		let C = length(o.yz); var dir = vec2f(1.0, 0.0); if (C > 0.0) { dir = o.yz / C; }
		var lo = 0.0; var hi = C;
		for (var i = 0; i < 8; i++) { let m = 0.5 * (lo + hi); if (mixInGamut(mixLinearOf(o.x, m * dir.x, m * dir.y))) { lo = m; } else { hi = m; } }
		rgb = mixLinearOf(o.x, lo * dir.x, lo * dir.y);
	}
	return clamp(rgb, vec3f(0.0), vec3f(1.0));
}
fn mixColor(z: MixState) -> vec3f { return mixGamut(mixLab(z)); }
fn mixRescue(km0: vec3f, z: MixState) -> vec3f {
	let km = clamp(km0, vec3f(0.0), vec3f(1.0));
	let k0 = mixOklab(km); let ck = length(k0.yz);
	var bound = 0.0; if (z.a.z > 0.0) { bound = z.b.y / z.a.z; }
	var wL = k0.x; if (z.a.x > 0.0) { wL = z.a.y / z.a.x; }
	let q = smoothstep(${MIX_OPPOSED_FROM.toFixed(9)}, ${MIX_OPPOSED_TO.toFixed(9)}, mixOpposition(z));
	if (q <= 0.0 && k0.x <= wL + ${MIX_LIGHT_FROM.toFixed(9)} && ck >= ${(1 - MIX_RESCUE_FROM).toFixed(9)} * bound) { return km; }
	let w = mixOklab(mixColor(z)); let cw = length(w.yz);
	let kl = smoothstep(${MIX_LIGHT_FROM.toFixed(9)}, ${MIX_LIGHT_TO.toFixed(9)}, k0.x - w.x);
	var kChroma = 0.0; if (cw > 1e-4) { kChroma = smoothstep(${MIX_RESCUE_FROM.toFixed(9)}, ${MIX_RESCUE_TO.toFixed(9)}, (cw - ck) / cw) * smoothstep(${MIX_RESCUE_NEUTRAL.toFixed(9)}, ${(2 * MIX_RESCUE_NEUTRAL).toFixed(9)}, cw); }
	let k = max(kChroma, kl) * (1.0 - q);
	var L = k0.x + (w.x - k0.x) * max(k * ${MIX_RESCUE_VALUE.toFixed(9)}, kl); var ab = k0.yz + (w.yz - k0.yz) * k;
	var rho = 1.0; if (bound > 0.0) { rho = min(1.0, length(vec2f(z.a.w, z.b.x)) / z.b.y); }
	let kc = q * smoothstep(${MIX_COMPLEMENT_FROM.toFixed(9)}, ${MIX_COMPLEMENT_TO.toFixed(9)}, 1.0 - rho) * smoothstep(${MIX_RESCUE_NEUTRAL.toFixed(9)}, ${(2 * MIX_RESCUE_NEUTRAL).toFixed(9)}, bound);
	if (kc > 0.0) {
		if (w.x < L) { L += (w.x - L) * max(kc * ${MIX_RESCUE_VALUE.toFixed(9)}, kl); }
		var h = 0.0; if (rho > 1e-4) { h = mixWheelToHue(atan2(z.b.x, z.a.w)); }
		let scale = bound * ${MIX_COMPLEMENT_KEEP.toFixed(9)} * rho * rho;
		ab += (vec2f(scale * cos(h), scale * sin(h)) - ab) * kc;
	} else if (kl > 0.0 && q > 0.0) {
		ab += (w.yz - ab) * kl;
	}
	if (k <= 0.0 && kc <= 0.0 && kl <= 0.0) { return km; }
	return mixGamut(vec3f(L, ab));
}
fn mixAdd(x: MixState, y: MixState, t: f32) -> MixState { return MixState(mix(x.a, y.a, t), mix(x.b, y.b, t)); }
fn mixLinear(a: vec3f, b: vec3f, tIn: f32) -> vec3f {
	let t = clamp(tIn, 0.0, 1.0);
	if (t <= 0.0) { return a; } if (t >= 1.0) { return b; }
	return mixColor(mixAdd(mixState(a), mixState(b), t));
}
`;
