#include <metal_stdlib>
using namespace metal;

constant float LIFT = 2.0, INDEX = 1.5, SPREAD = 0.010, AIR = 1.0;
constant float BALL = 26.0, SHINE = 3.2, INSIDE = 1.5, BULB = 8.0;
constant float WINDOW = 240.0, FINE = 2.0, SHEET = 0.1216;
constant int ACROSS = 48, ALONG = 64, LAMPS = 14;

struct Scene {
  float4 glass;
  float4 lamp;
  float4 rail;
  float2 sheet;
  float on;
  float pixel;
};

static float deep(float4 g) {
  return min(g.z * 0.87, 13.0);
}

static float4 hit(float3 o, float3 d, float4 g, float side) {
  const float4 miss = float4(0.0, 0.0, 1.0, -1.0);
  float k = g.z / deep(g);
  float3 p = float3(o.xy - g.xy, (o.z - LIFT - deep(g)) * k);
  float3 v = float3(d.xy, d.z * k);
  float s = g.w - g.z;
  float a = max(v.x * v.x + v.z * v.z, 0.0000001);
  float b = p.x * v.x + p.z * v.z;
  float h = b * b - a * (p.x * p.x + p.z * p.z - g.z * g.z);
  if (h < 0.0) { return miss; }
  float t = (-b - side * sqrt(h)) / a;
  float y = p.y + v.y * t;
  float c = clamp(y, -s, s);
  if (y != c || s < 0.01) {
    float3 q = p - float3(0.0, c, 0.0);
    float e = dot(v, v);
    float f = dot(q, v);
    float i = f * f - e * (dot(q, q) - g.z * g.z);
    if (i < 0.0) { return miss; }
    t = (-f - side * sqrt(i)) / e;
  }
  float3 w = p + v * t - float3(0.0, c, 0.0);
  return float4(normalize(float3(w.xy, w.z * k)), t);
}

static float mirror(float c, float first, float to) {
  float r = first / to;
  float s = r * r * (1.0 - c * c);
  if (s >= 1.0) { return 1.0; }
  float t = sqrt(1.0 - s);
  float x = (first * c - to * t) / (first * c + to * t);
  float y = (first * t - to * c) / (first * t + to * c);
  return 0.5 * (x * x + y * y);
}

static float outside(float2 p, float4 g) {
  float2 q = p - g.xy;
  return length(float2(q.x, max(abs(q.y) - (g.w - g.z), 0.0))) - g.z;
}

static float4 ray(float2 aim, float4 g, float3 lamp, float index) {
  const float4 none = float4(0.0);
  float3 way = float3(aim, LIFT + deep(g)) - lamp;
  float3 near = float3(g.xy, LIFT + deep(g)) - lamp;
  float3 d = normalize(way);
  float4 e = hit(lamp, d, g, 1.0);
  if (e.w < 0.0) { return none; }
  float c = -dot(d, e.xyz);
  if (c <= 0.0) { return none; }
  float left = -d.z * dot(near, near) / dot(way, way) * (1.0 - mirror(c, AIR, index));
  float3 p = lamp + d * e.w;
  d = refract(d, e.xyz, AIR / index);
  e = hit(p, d, g, -1.0);
  if (e.w < 0.0) { return none; }
  p = p + d * e.w;
  float back = mirror(clamp(dot(d, e.xyz), 0.0, 1.0), index, AIR);
  if (back >= 1.0) { return none; }
  left = left * (1.0 - back);
  d = refract(d, -e.xyz, index / AIR);
  if (d.z > -0.03) { return none; }
  return float4(p.xy - d.xy * (p.z / d.z), left, 1.0);
}

static float2 aim(uint node, float4 g, float3 lamp) {
  float2 at = float2(float(node % (ACROSS + 1)) / float(ACROSS), float(node / (ACROSS + 1)) / float(ALONG)) * 2.0 - 1.0;
  float straight = (g.w - g.z) / g.w;
  float2 q = float2(at.x, sign(at.y) * max(abs(at.y) - straight, 0.0) / (1.0 - straight));
  float2 disc = q * sqrt(1.0 - q.yx * q.yx * 0.5);
  float2 to = g.xy - lamp.xy;
  float drawn = length(float2(1.0, deep(g) / g.z * length(to) / (lamp.z - LIFT - deep(g)))) - 1.0;
  float2 w = to / max(length(to), 0.001);
  float2 side = normalize(float2(1.0, 0.0) + w * (drawn * w.x));
  float2 r = side * disc.x + float2(-side.y, side.x) * disc.y;
  float away = dot(w, r);
  return g.xy + (r + w * (drawn * away + 0.2 * (1.0 + drawn) * max(away, 0.0))) * (g.z * 1.06)
    + float2(0.0, clamp(at.y / max(straight, 0.0001), -1.0, 1.0) * (g.w - g.z));
}

struct Node {
  float4 at [[position]];
  float2 aim;
  float2 left;
  float3 color [[flat]];
};

vertex Node opusLightNode(uint i [[vertex_id]], uint n [[instance_id]], constant Scene& scene [[buffer(0)]]) {
  float k = float(n / 2);
  float r0 = BULB * sqrt((k + 0.5) / float(LAMPS));
  float3 lamp = scene.lamp.xyz + float3(cos(k * 2.39996) * r0, sin(k * 2.39996) * r0, 0.0);
  Node o;
  o.aim = aim(i, scene.glass, lamp);
  float4 r = ray(o.aim, scene.glass, lamp, INDEX + SPREAD * float(n % 2));
  float2 at = r.xy / WINDOW * 2.0 - 1.0;
  o.at = float4(at.x, -at.y, 0.0, 1.0);
  o.left = r.zw;
  o.color = (n % 2 == 1 ? float3(0.0, 0.0, 1.0) : float3(1.0, 1.0, 0.0)) * (scene.on * scene.lamp.w / float(LAMPS));
  return o;
}

fragment float4 opusLightMesh(Node o [[stage_in]]) {
  float2 a = dfdx(o.aim), b = dfdy(o.aim);
  float many = min(abs(a.x * b.y - a.y * b.x) * FINE * FINE, 24.0);
  if (o.left.y < 0.999) { discard_fragment(); }
  return float4(o.color * clamp(o.left.x, 0.0, 1.0) * many, 1.0);
}

static float bell(float x) {
  return exp(-x * x);
}

static float3 fall(float2 p, constant Scene& scene, texture2d<float> fallen) {
  if (scene.on <= 0.0) { return float3(0.0); }
  constexpr sampler between(filter::linear, address::clamp_to_edge);
  float2 at = p / WINDOW;
  float2 edge = 0.5 - abs(at - 0.5);
  float within = smoothstep(0.0, 0.12, min(edge.x, edge.y));
  if (within <= 0.0) { return float3(0.0); }
  float4 g = scene.glass;
  float away = length(float2(p.x - g.x, max(abs(p.y - g.y) - (g.w - g.z), 0.0)));
  float wide = (2.4 + 0.075 * away) / WINDOW;
  float3 sum = float3(0.0);
  float all = 0.0;
  for (int i = 0; i < 26; i++) {
    float t = float(i) * 2.39996;
    float r = sqrt((float(i) + 0.5) / 26.0);
    float w = exp(-2.2 * r * r);
    sum += w * fallen.sample(between, at + float2(cos(t), sin(t)) * wide * r * 1.6, level(0.0)).xyz;
    all += w;
  }
  return within * sum / all;
}

static float part(float2 p, float y, float first, float last, float soft) {
  float2 q = float2(p.x - clamp(p.x, first, last), p.y - y);
  return clamp((0.75 - length(q)) / soft + 0.5, 0.0, 1.0);
}

static float under(float2 p, constant Scene& scene, float soft) {
  float c = mix(SHEET, 1.0, 0.09 * part(p, scene.glass.y, scene.rail.x, scene.rail.y, soft));
  return mix(c, 1.0, part(p, scene.glass.y, scene.rail.z, scene.rail.w, soft));
}

static float room(float3 d) {
  float up = smoothstep(-0.1, 0.9, d.z);
  float window = smoothstep(0.35, 1.0, abs(0.30 * d.x + 0.95 * d.y) / max(length(d.xy), 0.001));
  return 0.12 + up * (0.16 + 0.95 * window * (1.0 - smoothstep(0.85, 1.0, d.z))) + smoothstep(0.75, 1.0, d.z);
}

static float ball(float3 p, float3 f, float3 lamp) {
  float3 to = lamp - p;
  float along = dot(to, f);
  if (along <= 0.0) { return 0.0; }
  return bell(length(to - f * along) / BALL);
}

static float4 look(float2 at, constant Scene& scene, texture2d<float> fallen) {
  const float3 into = float3(0.0, 0.0, -1.0);
  float4 g = scene.glass;
  float3 lamp = scene.lamp.xyz;
  float3 top = float3(at, 100.0);
  float4 face = hit(top, into, g, 1.0);
  if (face.w < 0.0) { return float4(room(float3(0.0)), 0.0, 0.0, 0.0); }
  float first = mirror(face.z, AIR, INDEX);
  float3 off = reflect(into, face.xyz);
  float4 c = float4(first * room(off), float3(first * 26.0 * scene.on * ball(top + into * face.w, off, lamp)));
  for (int k = 0; k < 2; k++) {
    float index = INDEX + SPREAD * float(k) * 2.0;
    float3 color = k == 1 ? float3(0.0, 0.0, 1.0) : float3(1.0, 1.0, 0.0);
    float3 p = top + into * face.w;
    float3 d = refract(into, face.xyz, AIR / index);
    float w = 1.0 - first;
    for (int i = 0; i < 4; i++) {
      float4 e = hit(p, d, g, -1.0);
      if (e.w < 0.0) { break; }
      p = p + d * e.w;
      float back = mirror(clamp(dot(d, e.xyz), 0.0, 1.0), index, AIR);
      if (back < 1.0) {
        float3 f = refract(d, -e.xyz, index / AIR);
        float2 q = p.xy - f.xy * (p.z / f.z);
        float4 seen = f.z > -0.06 ? float4(room(f), color * (SHINE * scene.on * ball(p, f, lamp)))
          : float4(under(q, scene, scene.pixel * 1.5), fall(q, scene, fallen) * INSIDE * color);
        c += w * (1.0 - back) * float4(seen.x * 0.5, seen.yzw);
      }
      w = w * back;
      if (w < 0.01) { break; }
      d = reflect(d, e.xyz);
    }
    c.x += w * 0.16;
  }
  return float4(c.x * 0.94 + 0.045, c.yzw);
}

static float3 shown(float4 c) {
  float3 teal = float3(0.0060, 0.3763, 0.2961) * c.yzw;
  float much = dot(teal, float3(0.333));
  float3 light = 1.0 - exp(-(teal + 0.3 * much * much));
  float gray = pow(min(c.x, 1.0), 2.2);
  return pow(gray + light * (1.0 - gray), float3(1.0 / 2.2));
}

vertex float4 opusLightWhole(uint i [[vertex_id]]) {
  return float4(float(i & 1) * 4.0 - 1.0, float(i >> 1) * 4.0 - 1.0, 0.0, 1.0);
}

fragment float4 opusLightPaint(float4 at [[position]], constant Scene& scene [[buffer(0)]], texture2d<float> fallen [[texture(0)]]) {
  float2 p = at.xy * scene.pixel;
  float d = outside(p, scene.glass);
  float cover = clamp(0.5 - d / scene.pixel, 0.0, 1.0);
  float edge = 0.45 * bell((d - 0.5) / 0.7) * step(0.0, d);
  float sheet = SHEET * (1.0 - edge);
  float3 lit = fall(p, scene, fallen) * smoothstep(0.0, 14.0, min(p.x - scene.sheet.x, scene.sheet.y - p.x));
  float3 beyond = shown(float4(sheet, lit)) - sheet;
  float3 within = cover > 0.0 ? shown(look(p, scene, fallen)) : float3(0.0);
  return float4(mix(beyond, within, cover), 1.0 - (1.0 - edge) * (1.0 - cover));
}
