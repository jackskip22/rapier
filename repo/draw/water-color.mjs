// SPDX-License-Identifier: AGPL-3.0-only
// Spectral primary data: MIT, copyright 2023 Ronald van Wijnen.
const PRIMARY = [[0.96853629,0.51567122,0.02055257,0.03147571,0.49108579,0.97901834],[0.96855103,0.5401552,0.02059936,0.03146636,0.46944057,0.97901649],[0.96859338,0.62645502,0.02062723,0.03140624,0.4016578,0.97901118],[0.96877345,0.75595012,0.02073387,0.03119611,0.2449042,0.97892146],[0.96942204,0.92826996,0.02114202,0.03053888,0.0682688,0.97858555],[0.97143709,0.97223624,0.02233154,0.02856855,0.02732883,0.97743705],[0.97541862,0.98616174,0.02556857,0.02459485,0.013606,0.97428075],[0.98074186,0.98955255,0.03330189,0.0192952,0.01000187,0.96663223],[0.98580992,0.98676237,0.05185294,0.01423112,0.01284127,0.94822893],[0.98971194,0.97312575,0.10087639,0.01033111,0.02636635,0.89937713],[0.99238027,0.91944277,0.24000413,0.00765876,0.07058713,0.76070164],[0.99409844,0.32564851,0.53589066,0.00593693,0.70421692,0.4642044],[0.995172,0.13820628,0.79874659,0.00485616,0.85473994,0.20123039],[0.99576545,0.05015143,0.91186529,0.00426186,0.95081565,0.08808402],[0.99593552,0.02912336,0.95399623,0.00409039,0.9717037,0.04592894],[0.99564041,0.02421691,0.97137099,0.00438375,0.97651888,0.02860373],[0.99464769,0.02660696,0.97939505,0.00537525,0.97429245,0.02060067],[0.99229579,0.03407586,0.98345207,0.00772962,0.97012917,0.01656701],[0.98638762,0.04835936,0.98553736,0.0136612,0.9425863,0.01451549],[0.96829712,0.0001172,0.98648905,0.03181352,0.99989207,0.01357964],[0.89228016,8.554e-05,0.98674535,0.10791525,0.99989891,0.01331243],[0.53740239,0.85267882,0.98657555,0.46249516,0.13823139,0.01347661],[0.15360445,0.93188793,0.98611877,0.84604333,0.06968113,0.01387181],[0.05705719,0.94810268,0.98559942,0.94275572,0.05628787,0.01435472],[0.03126539,0.94200977,0.98507063,0.96860996,0.06111561,0.01479836],[0.02205445,0.91478045,0.98460039,0.97783966,0.08987709,0.0151525],[0.01802271,0.87065445,0.98425301,0.98187757,0.13656016,0.01540513],[0.0161346,0.78827548,0.98403909,0.98377315,0.22169624,0.01557233],[0.01520947,0.65738359,0.98388535,0.98470202,0.32176956,0.0156571],[0.01475977,0.59909403,0.98376116,0.98515481,0.36157329,0.01571025],[0.01454263,0.56817268,0.98368246,0.98537114,0.4836192,0.01571916],[0.01444459,0.54031997,0.98365023,0.98546685,0.46488579,0.01572133],[0.01439897,0.52110241,0.98361309,0.98550011,0.47440306,0.01572502],[0.0143762,0.51041094,0.98357259,0.98551031,0.4857699,0.01571717],[0.01436343,0.50526577,0.98353856,0.98550741,0.49267971,0.01571905],[0.01435687,0.5025508,0.98351247,0.98551323,0.49625685,0.01571059],[0.0143537,0.50126452,0.98350101,0.98551563,0.49807754,0.01569728],[0.01435408,0.50083021,0.98350852,0.98551547,0.49889859,0.0157002]];
export const BASIS = [[0.144743833,0.144847034,0.145233528,0.148642925,0.1566473,0.160803247,0.163134454,0.163947199,0.162866728,0.158986566,0.152152115,0.144901518,0.156915559,0.168947277,0.17569194,0.178923338,0.179856584,0.179127835,0.176926111,0.180263308,0.172385012,0.15217366,0.160990797,0.167197369,0.16905614,0.167901916,0.165731364,0.162708073,0.16097732,0.160719084,0.157829839,0.158860309,0.158991381,0.158916191,0.15884511,0.158813023,0.158797588,0.158784822],[0.2006507,0.200734466,0.201157999,0.205202656,0.216248783,0.223051831,0.227498718,0.228904486,0.224479714,0.209074751,0.17581839,0.126608791,0.0917065879,0.0717985956,0.05996734,0.0525844968,0.0471220826,0.041890288,0.0350957201,0.024244145,-0.0071224411,-0.061232107,-0.127220064,-0.154647918,-0.165194307,-0.169657862,-0.171794189,-0.17315137,-0.174550849,-0.175246762,-0.175836035,-0.176081723,-0.176288524,-0.176425604,-0.176490175,-0.176533203,-0.176562654,-0.176565623],[-0.035998424,-0.0411553843,-0.0584225207,-0.0967604802,-0.164214633,-0.191855542,-0.203162424,-0.202360882,-0.189525132,-0.160174428,-0.10513603,0.0900430122,0.175198123,0.241574044,0.272161563,0.284965297,0.286407151,0.280050769,0.264225901,0.299245163,0.264083094,-0.0458895555,-0.120228447,-0.147841551,-0.15314784,-0.142178362,-0.124611088,-0.0975401934,-0.0684745358,-0.0572189332,-0.0374670444,-0.0373213564,-0.0342851422,-0.0318162487,-0.0304551577,-0.0297460819,-0.0293930732,-0.029249454],[0.344133738,0.336162141,0.309070046,0.221411204,0.0295602293,-0.0694855607,-0.124145812,-0.147873622,-0.151240006,-0.141446195,-0.121852066,0.115497607,0.0425034362,-0.0171864453,-0.0586672404,-0.0812837915,-0.0905015036,-0.0900655396,-0.0858501297,-0.105300436,-0.0797832467,-0.25978305,-0.270165959,-0.24014803,-0.203422766,-0.139985535,-0.0717659254,0.010228347,0.0741646672,0.0941222877,0.151028653,0.141182634,0.144032496,0.148148876,0.150698567,0.151999012,0.152662871,0.1529685],[-0.0476792725,-0.0449242183,-0.0346040108,0.0081898523,0.122538339,0.183146116,0.200358004,0.171536835,0.0909287258,-0.0530882381,-0.25335556,-0.417970888,-0.349589793,-0.211601016,-0.106953963,-0.043024748,-0.00911786979,0.0100127843,0.0286096199,0.301193713,0.477056543,-0.00160598933,-0.0708420138,-0.138053734,-0.158175515,-0.143450166,-0.113930788,-0.0654739997,-0.00455503919,0.0219408029,0.0495691149,0.0580662431,0.0668488868,0.0725423641,0.0754497626,0.0769963666,0.0777574509,0.0780243284],[0.290996251,0.286852099,0.272103261,0.215389669,0.0360686531,-0.0894266362,-0.170830696,-0.209875627,-0.21127974,-0.18134231,-0.138702409,-0.0991078151,-0.128224048,-0.110970086,-0.0832060158,-0.0596182616,-0.0391863176,-0.0162539832,0.0188032415,0.114896271,0.228515218,0.312489168,0.297756959,0.239486853,0.187652558,0.122563537,0.0589966857,-0.0098208113,-0.0612730631,-0.0779144886,-0.11602337,-0.11111627,-0.113673996,-0.116659783,-0.118448193,-0.11936334,-0.119828932,-0.120029751],[-0.060868558,-0.0502195656,-0.016476961,-0.00449813657,-0.028280718,-0.0509495154,-0.0584571105,-0.0447649084,-0.00354809154,0.073965524,0.192509224,0.160388885,0.0650678003,-0.0861272136,-0.132214431,-0.121170564,-0.0664229923,0.0210227928,0.141549565,-0.172886135,0.0233585835,0.70650928,0.163848301,-0.177272509,-0.301590301,-0.279438194,-0.204733287,-0.0919613235,-0.0157143798,0.000682201832,0.0890029309,0.0635618399,0.0625446542,0.0662934564,0.069005033,0.0703885098,0.0711588424,0.0715454973]];
const BANDS = [2,4,6,8,10,12,14,16,18,20,22,24,26,28,30,32];
const DISPLAY = [[-0.0185342828,0.00125732221,0.0376531032],[0.0271172479,-0.0238617237,0.0837836352],[0.061846968,-0.0440301077,0.335918786],[-0.0251876919,-0.0108180897,0.472066175],[-0.0267762715,0.0276227832,0.120893851],[-0.106661141,0.187516329,0.0891664566],[-0.25563284,0.0612033517,-0.0878264444],[0.0553118586,0.637682273,0.0354638566],[-0.00205959884,0.0381634197,-0.054068349],[0.185964066,0.130888366,-0.0141850266],[0.598121274,0.0619969458,-0.00836663414],[0.1810342,-0.0477126035,-0.0176098962],[0.163944723,-0.0328600536,0.0104368538],[0.247336545,0.0775262441,-0.00997468964],[-0.545012194,-0.11495556,0.0179262227],[0.459187138,0.0503811041,-0.0112778998]];

const linearChannel = x => x < .04045 ? x/12.92 : Math.pow((x+.055)/1.055,2.4);
const srgbChannel = x => x <= .0031308 ? 12.92 * x : 1.055 * Math.max(0, x) ** (1 / 2.4) - .055;
const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;
export const WHITE = new Float32Array([0,0,0,0,0,0,0,1]);

function encodeLinear(rgb) {
 const white=Math.min(...rgb),[r,g,b]=rgb.map(x=>x-white);
 const weight=[Math.min(g,b),Math.min(r,b),Math.min(r,g),Math.max(0,Math.min(r-b,r-g)),Math.max(0,Math.min(g-b,g-r)),Math.max(0,Math.min(b-r,b-g))];
 const absorption=PRIMARY.map(row=>-Math.log(Math.max(.0001,row.reduce((sum,value,j)=>sum+value*weight[j],white))));
 const pigment=new Float32Array(8);
 for(let coordinate=0;coordinate<7;coordinate++)pigment[coordinate]=BASIS[coordinate].reduce((sum,value,i)=>sum+value*absorption[i],0);
 if(!pigment.some(Boolean))pigment[7]=WHITE[7];
 return pigment;
}

export function encodeRgb(srgb) {
 if(!srgb||srgb.length!==3||!Array.from(srgb).every(x=>Number.isFinite(x)&&x>=0&&x<=1))throw new RangeError('Expected three sRGB values between zero and one');
 return encodeLinear(Array.from(srgb,linearChannel));
}

export function encodeHex(hex) {
 if(typeof hex!=='string'||!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex))throw new RangeError('Expected an RGB hexadecimal color');
 const digits=hex.length===4?Array.from(hex.slice(1),x=>x+x).join(''):hex.slice(1);
 return encodeRgb([0,2,4].map(i=>parseInt(digits.slice(i,i+2),16)/255));
}

export function toLinear(pigment) {
 const rgb=[0,0,0];
 for(let sample=0;sample<BANDS.length;sample++){
  let absorption=0;
  for(let coordinate=0;coordinate<7;coordinate++)absorption+=pigment[coordinate]*BASIS[coordinate][BANDS[sample]];
  const light=Math.exp(-Math.max(0,absorption));
  for(let channel=0;channel<3;channel++)rgb[channel]+=light*DISPLAY[sample][channel];
 }
 return rgb;
}

export const COLOR_WGSL = `
fn waterColor(a:vec4<f32>,b:vec4<f32>)->vec3<f32>{
 var rgb=vec3<f32>(0.0);
 rgb += exp(-max(dot(a,vec4<f32>(0.145233528,0.201157999,-0.0584225207,0.309070046))+dot(b.xyz,vec3<f32>(-0.0346040108,0.272103261,-0.016476961)),0.0))*vec3<f32>(-0.0185342828,0.00125732221,0.0376531032);
 rgb += exp(-max(dot(a,vec4<f32>(0.1566473,0.216248783,-0.164214633,0.0295602293))+dot(b.xyz,vec3<f32>(0.122538339,0.0360686531,-0.028280718)),0.0))*vec3<f32>(0.0271172479,-0.0238617237,0.0837836352);
 rgb += exp(-max(dot(a,vec4<f32>(0.163134454,0.227498718,-0.203162424,-0.124145812))+dot(b.xyz,vec3<f32>(0.200358004,-0.170830696,-0.0584571105)),0.0))*vec3<f32>(0.061846968,-0.0440301077,0.335918786);
 rgb += exp(-max(dot(a,vec4<f32>(0.162866728,0.224479714,-0.189525132,-0.151240006))+dot(b.xyz,vec3<f32>(0.0909287258,-0.21127974,-0.00354809154)),0.0))*vec3<f32>(-0.0251876919,-0.0108180897,0.472066175);
 rgb += exp(-max(dot(a,vec4<f32>(0.152152115,0.17581839,-0.10513603,-0.121852066))+dot(b.xyz,vec3<f32>(-0.25335556,-0.138702409,0.192509224)),0.0))*vec3<f32>(-0.0267762715,0.0276227832,0.120893851);
 rgb += exp(-max(dot(a,vec4<f32>(0.156915559,0.0917065879,0.175198123,0.0425034362))+dot(b.xyz,vec3<f32>(-0.349589793,-0.128224048,0.0650678003)),0.0))*vec3<f32>(-0.106661141,0.187516329,0.0891664566);
 rgb += exp(-max(dot(a,vec4<f32>(0.17569194,0.05996734,0.272161563,-0.0586672404))+dot(b.xyz,vec3<f32>(-0.106953963,-0.0832060158,-0.132214431)),0.0))*vec3<f32>(-0.25563284,0.0612033517,-0.0878264444);
 rgb += exp(-max(dot(a,vec4<f32>(0.179856584,0.0471220826,0.286407151,-0.0905015036))+dot(b.xyz,vec3<f32>(-0.00911786979,-0.0391863176,-0.0664229923)),0.0))*vec3<f32>(0.0553118586,0.637682273,0.0354638566);
 rgb += exp(-max(dot(a,vec4<f32>(0.176926111,0.0350957201,0.264225901,-0.0858501297))+dot(b.xyz,vec3<f32>(0.0286096199,0.0188032415,0.141549565)),0.0))*vec3<f32>(-0.00205959884,0.0381634197,-0.054068349);
 rgb += exp(-max(dot(a,vec4<f32>(0.172385012,-0.0071224411,0.264083094,-0.0797832467))+dot(b.xyz,vec3<f32>(0.477056543,0.228515218,0.0233585835)),0.0))*vec3<f32>(0.185964066,0.130888366,-0.0141850266);
 rgb += exp(-max(dot(a,vec4<f32>(0.160990797,-0.127220064,-0.120228447,-0.270165959))+dot(b.xyz,vec3<f32>(-0.0708420138,0.297756959,0.163848301)),0.0))*vec3<f32>(0.598121274,0.0619969458,-0.00836663414);
 rgb += exp(-max(dot(a,vec4<f32>(0.16905614,-0.165194307,-0.15314784,-0.203422766))+dot(b.xyz,vec3<f32>(-0.158175515,0.187652558,-0.301590301)),0.0))*vec3<f32>(0.1810342,-0.0477126035,-0.0176098962);
 rgb += exp(-max(dot(a,vec4<f32>(0.165731364,-0.171794189,-0.124611088,-0.0717659254))+dot(b.xyz,vec3<f32>(-0.113930788,0.0589966857,-0.204733287)),0.0))*vec3<f32>(0.163944723,-0.0328600536,0.0104368538);
 rgb += exp(-max(dot(a,vec4<f32>(0.16097732,-0.174550849,-0.0684745358,0.0741646672))+dot(b.xyz,vec3<f32>(-0.00455503919,-0.0612730631,-0.0157143798)),0.0))*vec3<f32>(0.247336545,0.0775262441,-0.00997468964);
 rgb += exp(-max(dot(a,vec4<f32>(0.157829839,-0.175836035,-0.0374670444,0.151028653))+dot(b.xyz,vec3<f32>(0.0495691149,-0.11602337,0.0890029309)),0.0))*vec3<f32>(-0.545012194,-0.11495556,0.0179262227);
 rgb += exp(-max(dot(a,vec4<f32>(0.158991381,-0.176288524,-0.0342851422,0.144032496))+dot(b.xyz,vec3<f32>(0.0668488868,-0.113673996,0.0625446542)),0.0))*vec3<f32>(0.459187138,0.0503811041,-0.0112778998);
 return rgb;
}
`;

export const MIX_CHANNELS = 8, MIX_GRAY = 2e-4;
export const MIX_STRENGTH = 1, MIX_KEEP = .3, MIX_DARKEN = 1.25;
export const MIX_CANCEL = .2, MIX_CANCEL_TOP = .5;
export const MIX_OPPOSED_FROM = -.78, MIX_OPPOSED_TO = -.92, MIX_OPPOSED_MIN = .0005;
export const MIX_WHEEL = [[1, -15], [29, 0], [53, 50], [110, 120], [142, 165], [160, 192], [195, 214], [239, 227], [264, 240], [294, 280], [328, 320], [361, 345]];
export const MIX_RESCUE_FROM = .1, MIX_RESCUE_TO = .7, MIX_RESCUE_VALUE = .5, MIX_RESCUE_NEUTRAL = .03;
export const MIX_COMPLEMENT_FROM = .05, MIX_COMPLEMENT_TO = .32, MIX_COMPLEMENT_KEEP = .3;
export const MIX_LIGHT_FROM = .02, MIX_LIGHT_TO = .08;

const TAU = Math.PI * 2, DEG = Math.PI / 180;
export const MIX_HUE_RAD = MIX_WHEEL.map(a => a[0] * DEG), MIX_WHEEL_RAD = MIX_WHEEL.map(a => a[1] * DEG);
const wrap = (x, lo) => { x = (x - lo) % TAU; return (x < 0 ? x + TAU : x) + lo; };
function piecewise(x, xs, ys) {
 x = wrap(x, xs[0]);
 let i = 1;
 while (i < xs.length - 1 && x > xs[i]) i++;
 return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
}
export const hueToWheel = h => piecewise(h, MIX_HUE_RAD, MIX_WHEEL_RAD);
export const wheelToHue = w => piecewise(w, MIX_WHEEL_RAD, MIX_HUE_RAD);

export function linearToOklab(r, g, b, out) {
 const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
 const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
 const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
 out[0] = .2104542553 * l + .793617785 * m - .0040720468 * s;
 out[1] = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s;
 out[2] = .0259040371 * l + .7827717662 * m - .808675766 * s;
 return out;
}
export function oklabToLinear(L, a, b, out) {
 const l1 = L + .3963377774 * a + .2158037573 * b, m1 = L - .1055613458 * a - .0638541728 * b, s1 = L - .0894841775 * a - 1.291485548 * b;
 const l = l1 * l1 * l1, m = m1 * m1 * m1, s = s1 * s1 * s1;
 out[0] = 4.0767416621 * l - 3.3077115913 * m + .2309699292 * s;
 out[1] = -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s;
 out[2] = -.0041960863 * l - .7034186147 * m + 1.707614701 * s;
 return out;
}

const tmpLab = new Float64Array(3), tmpRgb = new Float64Array(3), wlab = new Float64Array(3), kmLab = new Float64Array(3), wheelRgb = new Float64Array(3);
const za = new Float64Array(MIX_CHANNELS), zb = new Float64Array(MIX_CHANNELS);
const smooth = (a, b, x) => { x = clamp01((x - a) / (b - a)); return x * x * (3 - 2 * x); };
const inGamut = (r, g, b) => r >= -1e-7 && g >= -1e-7 && b >= -1e-7 && r <= 1 + 1e-7 && g <= 1 + 1e-7 && b <= 1 + 1e-7;

export function mixState(r, g, b, out, offset = 0, weight = 1) {
 linearToOklab(clamp01(r), clamp01(g), clamp01(b), tmpLab);
 const L = tmpLab[0], C0 = Math.sqrt(tmpLab[1] * tmpLab[1] + tmpLab[2] * tmpLab[2]), C = C0 < MIX_GRAY ? 0 : C0, s = Math.exp(-MIX_STRENGTH * L);
 const w = C > 0 ? hueToWheel(Math.atan2(tmpLab[2], tmpLab[1])) : 0, sc = s * C;
 out[offset] = weight; out[offset + 1] = weight * L; out[offset + 2] = weight * s;
 out[offset + 3] = weight * sc * Math.cos(w); out[offset + 4] = weight * sc * Math.sin(w);
 out[offset + 5] = weight * sc;
 out[offset + 6] = weight * sc * Math.cos(2 * w); out[offset + 7] = weight * sc * Math.sin(2 * w);
 return out;
}

function opposition(z, offset) {
 const sc = z[offset + 5]; if (!(sc > 0)) return 1;
 const m1x = z[offset + 3] / sc, m1y = z[offset + 4] / sc, m2x = z[offset + 6] / sc, m2y = z[offset + 7] / sc;
 const a = 1 - (m1x * m1x + m1y * m1y), b = 1 - (m2x * m2x + m2y * m2y);
 if (a < MIX_OPPOSED_MIN) return 1;
 const c = Math.max(-1, Math.min(1, b / (2 * a) - 1));
 return 1 + (c - 1) * smooth(MIX_OPPOSED_MIN, 4 * MIX_OPPOSED_MIN, a);
}

export function mixLab(z, out, offset = 0) {
 const W = z[offset], s = z[offset + 2];
 let L = W > 0 ? z[offset + 1] / W : 0, C = 0, h = 0;
 if (s > 0) {
  const vx = z[offset + 3] / s, vy = z[offset + 4] / s, mean = z[offset + 5] / s;
  const v = Math.sqrt(vx * vx + vy * vy);
  if (mean > 1e-9) {
   const rho = Math.min(1, v / mean), x = Math.min(1, Math.max(0, (rho - MIX_CANCEL) / (MIX_CANCEL_TOP - MIX_CANCEL)));
   C = mean * Math.pow(rho, MIX_KEEP) * x * x * (3 - 2 * x);
   L -= MIX_DARKEN * Math.max(0, mean - v);
   h = wheelToHue(Math.atan2(vy, vx));
  }
 }
 out[0] = clamp01(L); out[1] = C * Math.cos(h); out[2] = C * Math.sin(h);
 return out;
}

function labToGamut(L, a, b, out) {
 oklabToLinear(L, a, b, tmpRgb);
 if (!inGamut(tmpRgb[0], tmpRgb[1], tmpRgb[2])) {
  const C = Math.sqrt(a * a + b * b), ca = C > 0 ? a / C : 1, sa = C > 0 ? b / C : 0;
  let lo = 0, hi = C;
  for (let i = 0; i < 8; i++) { const m = (lo + hi) / 2; oklabToLinear(L, m * ca, m * sa, tmpRgb); if (inGamut(tmpRgb[0], tmpRgb[1], tmpRgb[2])) lo = m; else hi = m; }
  oklabToLinear(L, lo * ca, lo * sa, tmpRgb);
 }
 out[0] = clamp01(tmpRgb[0]); out[1] = clamp01(tmpRgb[1]); out[2] = clamp01(tmpRgb[2]);
 return out;
}

export function mixColor(z, out, offset = 0) { mixLab(z, wlab, offset); return labToGamut(wlab[0], wlab[1], wlab[2], out); }

export function mixRescue(km, z, out, offset = 0) {
 linearToOklab(clamp01(km[0]), clamp01(km[1]), clamp01(km[2]), kmLab);
 const ck = Math.sqrt(kmLab[1] * kmLab[1] + kmLab[2] * kmLab[2]), s = z[offset + 2];
 const bound = s > 0 ? z[offset + 5] / s : 0;
 const wL = z[offset] > 0 ? z[offset + 1] / z[offset] : kmLab[0];
 const q = smooth(MIX_OPPOSED_FROM, MIX_OPPOSED_TO, opposition(z, offset));
 if (q === 0 && kmLab[0] <= wL + MIX_LIGHT_FROM && ck >= (1 - MIX_RESCUE_FROM) * bound) {
  out[0] = clamp01(km[0]); out[1] = clamp01(km[1]); out[2] = clamp01(km[2]); return out;
 }
 mixColor(z, wheelRgb, offset);
 linearToOklab(wheelRgb[0], wheelRgb[1], wheelRgb[2], tmpLab);
 const cw = Math.sqrt(tmpLab[1] * tmpLab[1] + tmpLab[2] * tmpLab[2]);
 const kl = smooth(MIX_LIGHT_FROM, MIX_LIGHT_TO, kmLab[0] - tmpLab[0]);
 const kChroma = cw > 1e-4 ? smooth(MIX_RESCUE_FROM, MIX_RESCUE_TO, (cw - ck) / cw) * smooth(MIX_RESCUE_NEUTRAL, 2 * MIX_RESCUE_NEUTRAL, cw) : 0;
 const k = Math.max(kChroma, kl) * (1 - q);
 let L = kmLab[0] + (tmpLab[0] - kmLab[0]) * Math.max(k * MIX_RESCUE_VALUE, kl);
 let a = kmLab[1] + (tmpLab[1] - kmLab[1]) * k;
 let b = kmLab[2] + (tmpLab[2] - kmLab[2]) * k;
 const rho = bound > 0 ? Math.min(1, Math.sqrt(z[offset + 3] * z[offset + 3] + z[offset + 4] * z[offset + 4]) / z[offset + 5]) : 1;
 const kc = q * smooth(MIX_COMPLEMENT_FROM, MIX_COMPLEMENT_TO, 1 - rho) * smooth(MIX_RESCUE_NEUTRAL, 2 * MIX_RESCUE_NEUTRAL, bound);
 if (kc > 0) {
  if (tmpLab[0] < L) L += (tmpLab[0] - L) * Math.max(kc * MIX_RESCUE_VALUE, kl);
  const h = rho > 1e-4 ? wheelToHue(Math.atan2(z[offset + 4], z[offset + 3])) : 0;
  const scale = bound * MIX_COMPLEMENT_KEEP * rho * rho;
  a += (scale * Math.cos(h) - a) * kc;
  b += (scale * Math.sin(h) - b) * kc;
 } else if (kl > 0 && q > 0) {
  a += (tmpLab[1] - a) * kl;
  b += (tmpLab[2] - b) * kl;
 }
 if (k === 0 && kc === 0 && kl === 0) { out[0] = clamp01(km[0]); out[1] = clamp01(km[1]); out[2] = clamp01(km[2]); return out; }
 return labToGamut(L, a, b, out);
}

export function mixLinear(ar, ag, ab, br, bg, bb, t, out) {
 t = clamp01(t);
 if (t === 0) { out[0] = ar; out[1] = ag; out[2] = ab; return out; }
 if (t === 1) { out[0] = br; out[1] = bg; out[2] = bb; return out; }
 mixState(ar, ag, ab, za); mixState(br, bg, bb, zb);
 for (let i = 0; i < MIX_CHANNELS; i++) za[i] += (zb[i] - za[i]) * t;
 return mixColor(za, out);
}

export const linearToHex = c => '#' + Array.from(c, x => Math.round(srgbChannel(clamp01(x)) * 255).toString(16).padStart(2, '0')).join('');

const PAPER_WHITE = [.96, .955, .94];
const hexToLinearRgb = hex => [1, 3, 5].map(i => linearChannel(parseInt(hex.slice(i, i + 2), 16) / 255));
const waterShownLinear = value => {
 const lin = toLinear(value), white = 1 - Math.exp(-2.2 * Math.max(0, value[7] ?? 0));
 return lin.map((v, i) => clamp01(v * (1 - white) + PAPER_WHITE[i] * white));
};

export function mixWaterCoefficients(xCoeffs, xHex, yCoeffs, yHex, amount, swatchPath = .55) {
 const raw = xCoeffs.map((v, i) => v * (1 - amount) + yCoeffs[i] * amount);
 if (amount <= 0 || amount >= 1 || xHex === yHex) return raw;
 const aLin = hexToLinearRgb(xHex), bLin = hexToLinearRgb(yHex);
 const rawScaled = raw.slice(0, 7).some(Boolean) ? raw.map(v => v * swatchPath) : raw;
 const rawLin = waterShownLinear(rawScaled);
 mixState(aLin[0], aLin[1], aLin[2], za); mixState(bLin[0], bLin[1], bLin[2], zb);
 for (let i = 0; i < MIX_CHANNELS; i++) za[i] += (zb[i] - za[i]) * amount;
 const rescued = [0, 0, 0];
 mixRescue(rawLin, za, rescued);
 if (Math.abs(rescued[0] - rawLin[0]) + Math.abs(rescued[1] - rawLin[1]) + Math.abs(rescued[2] - rawLin[2]) < 1e-6) return raw;
 const maxCover = Math.min(.85, Math.min(...rescued) * .75 / PAPER_WHITE[0]);
 const rawCover = 1 - Math.exp(-2.2 * Math.max(0, raw[7] * swatchPath));
 const cover = Math.min(rawCover, Math.max(0, maxCover));
 const op = cover > 0 ? -Math.log(1 - cover) / (2.2 * swatchPath) : 0;
 const trans = rescued.map((v, i) => clamp01((v - PAPER_WHITE[i] * cover) / Math.max(1e-4, 1 - cover)));
 const enc = encodeLinear(trans);
 return Array.from(enc, (v, i) => i < 7 ? v / swatchPath : op);
}

const LMS=[[.4122214708,.5363325363,.0514459929],[.2119034982,.6806995451,.1073969566],[.0883024619,.2817188376,.6299787005]];
const LAB=[[.2104542553,.793617785,-.0040720468],[1.9779984951,-2.428592205,.4505937099],[.0259040371,.7827717662,-.808675766]];
const oklab=rgb=>{const lms=LMS.map(row=>Math.cbrt(row.reduce((sum,v,i)=>sum+v*Math.max(0,rgb[i]),0)));return LAB.map(row=>row.reduce((sum,v,i)=>sum+v*lms[i],0));};
export function waterMixes(srgb,paints,count=3){
 const target=oklab(Array.from(srgb,linearChannel)),levels=[.02,.05,.1,.2,.35,.6,1,1.6,2.5],found=[];
 const mix=(rows,c)=>{const sum=new Float32Array(8);let paint=false;if(rows.length===2&&rows[0].colour&&rows[1].colour){const total=c[0]+c[1];if(total>0){const base=mixWaterCoefficients(rows[0].coefficients,rows[0].colour,rows[1].coefficients,rows[1].colour,c[1]/total);for(let j=0;j<7;j++)sum[j]=base[j]*total;paint=true;}}rows.forEach((row,i)=>{for(let j=paint?7:0;j<8;j++)sum[j]+=(row.coefficients[j]||0)*c[i];});return sum;};
 const render=sum=>{const lin=toLinear(sum),w=1-Math.exp(-2.2*Math.max(0,sum[7]));if(!w)return lin;const ink=sum.subarray(0,7).some(v=>Math.abs(v)>1e-6);return [.96,.955,.94].map((g,i)=>ink?lin[i]*(1-w)+g*w:g*w);};
 const distance=(rows,c)=>{const lab=oklab(render(mix(rows,c)));return 100*Math.hypot(...lab.map((v,i)=>v-target[i]));};
 const fit=rows=>{
  let best={c:null,d:Infinity};
  for(const a of levels)for(const b of rows.length>1?levels:[0]){const c=rows.length>1?[a,b]:[a],d=distance(rows,c);if(d<best.d)best={c,d};}
  for(let step=.5;step>.005;step/=2)for(let better=true;better;){better=false;
   for(let i=0;i<rows.length;i++)for(const f of [1+step,1/(1+step)]){const c=best.c.slice();c[i]*=f;if(c[i]<.02)continue;const d=distance(rows,c);if(d<best.d-1e-6){best={c,d};better=true;}}}
  const total=best.c[0]+(best.c[1]||0);
  if(rows.length>1&&Math.min(...best.c)<.03*total)return;
  found.push({paints:rows,amounts:best.c,coefficients:Array.from(mix(rows,best.c)),distance:best.d,rank:best.d+2*(rows.length-1)+2*rows.filter(row=>row.id==='lamp-black').length});
 };
 paints.forEach((a,i)=>{fit([a]);for(const b of paints.slice(i+1))fit([a,b]);});
 return found.sort((x,y)=>x.rank-y.rank).slice(0,count);
}
