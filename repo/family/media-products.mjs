// SPDX-License-Identifier: AGPL-3.0-only
function freeze(value) {
	if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
	Object.freeze(value);
	for (const item of Object.values(value)) freeze(item);
	return value;
}
export const MEDIA_PRODUCTS = freeze({
	"publisher": {
		"windowsPublisher": "CN=86A860FB-6C9C-44AA-B05F-2197A316301D",
		"windowsPublisherDisplayName": "Jack Skipworth",
		"windowsExecutable": "media-host.exe"
	},
	"apps": {
		"opus": {
			"appId": "opusconverter",
			"name": "Opus Converter",
			"storeListingName": "Opus Audio Converter",
			"description": "Private, offline audio conversion",
			"productId": "opusconverterpro",
			"playPurchaseOption": "lifetime",
			"androidApplicationId": "app.opusconverter",
			"windowsIdentityName": "JackSkipworth.OpusAudioConverter",
			"windowsApplicationId": "OpusConverter",
			"freeFormats": [
				"opus"
			],
			"listPrice": {
				"currency": "USD",
				"minorUnits": 100
			},
			"free": [
				"allInputs",
				"opus",
				"trim",
				"metadata",
				"artwork"
			],
			"unlocks": [
				"otherOutputFormats"
			]
		},
		"video": {
			"appId": "videoshrinker",
			"name": "Video Shrinker",
			"storeListingName": "Video Shrinker - Compress & Convert",
			"description": "Private, offline video compression and conversion",
			"productId": "videoshrinkerpro",
			"playPurchaseOption": "lifetime",
			"androidApplicationId": "app.videoshrinker",
			"windowsIdentityName": "JackSkipworth.VideoShrinker-CompressConvert",
			"windowsApplicationId": "VideoShrinker",
			"freeFormats": [
				"mp4",
				"mov",
				"webm",
				"mkv",
				"ts"
			],
			"listPrice": {
				"currency": "USD",
				"minorUnits": 100
			},
			"free": [
				"videoIn",
				"videoOut",
				"sizing",
				"estimate",
				"filename"
			],
			"unlocks": [
				"trim",
				"metadata",
				"audioFormats",
				"customAudio"
			]
		}
	},
	"about": {
		"androidAudioConverterPlayLive": true,
		"badges": {
			"android": {
				"store": "android",
				"alt": "Get it on Google Play",
				"width": 155,
				"height": 60,
				"src": "data:image/png;base64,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"
			},
			"windows": {
				"store": "windows",
				"alt": "Get it from Microsoft",
				"width": 150,
				"height": 41,
				"src": "data:image/svg+xml,<svg width='161' height='44' viewBox='0 0 161 44' fill='none' xmlns='http://www.w3.org/2000/svg'><rect x='1' y='1' width='159' height='42' rx='4' fill='%23202020'/><rect x='.5' y='.5' width='160' height='43' rx='4.5' stroke='%23000' stroke-opacity='.1'/><g clip-path='url(%23a)'><path id='q' d='M10.3438 14.6667C10.3438 14.1604 10.7542 13.75 11.2604 13.75H30.7396C31.2458 13.75 31.6562 14.1604 31.6562 14.6667V28.5313C31.6562 30.6196 29.9633 32.3125 27.875 32.3125H14.125C12.0367 32.3125 10.3438 30.6196 10.3438 28.5313V14.6667Z' fill='url(%23g)'/><mask id='b' style='mask-type:alpha' maskUnits='userSpaceOnUse' x='10' y='13' width='22' height='20'><use href='%23q'/></mask><g mask='url(%23b)'><g filter='url(%23d)'><path d='M15.84 14.44V11.69H26.16v2.75' stroke='url(%23i)' stroke-width='1.375' stroke-linecap='round'/></g></g><g filter='url(%23d)'><path d='M20.66 18.56H16.53v4.13h4.13V18.56z' fill='%23F25022'/><path d='M25.47 18.56H21.34v4.13h4.13V18.56z' fill='%237FBA00'/><path d='M25.47 23.38H21.34V27.5h4.13V23.38z' fill='%23FFB900'/><path d='M20.66 23.38H16.53V27.5h4.13V23.38z' fill='%2300A4EF'/></g><path d='M15.84 14.44V12.38c0-.38.31-.69.69-.69h8.94c.38 0 .69.31.69.69v2.06' stroke='url(%23j)' stroke-width='1.375' stroke-linecap='round'/><rect id='r' x='16.531' y='11' width='8.938' height='1.375' fill='url(%23k)'/><mask id='c' style='mask-type:alpha' maskUnits='userSpaceOnUse' x='16' y='11' width='10' height='2'><use href='%23r'/></mask><g mask='url(%23c)'><g filter='url(%23f)'><rect x='14.545' y='11.688' width='1.986' height='3.438' fill='%23C4C4C4'/></g></g></g><path transform='scale(.04)' d='M973 425v-175h48q47 0 70 21t23 64q0 41-26 65t-69 25h-46zm20-156v137h27q34 0 53-18t19-52-18-51-53-16h-28zm205 159q-28 0-45-18t-16-46q0-31 17-49t47-18q28 0 43 17t16 48-17 48-45 18zm1-17q20 0 30-12t11-36-11-36-30-13-30 13-11 36 11 35 30 13zm251-111-38 125h-21l-26-90q-1-3-1-5t0-6h-1q0 3-1 5t-1 6l-28 90h-20l-38-125h21l26 94q0 2 1 5t0 6h1q1-2 1-5t1-6l29-94h19l25 94q1 3 1 5t1 6h1q0-2 1-5t1-6l26-94h20zm126 125h-20v-71q0-20-7-30t-22-10-25 11-9 29v71h-20v-125h20v21h0q7-12 18-18t23-6q21 0 32 13t10 39v76zm38 0v-185h20v185h-20zm113 3q-28 0-44-18t-17-46q0-31 17-49t47-18q28 0 44 17t15 48-17 48-45 18zm2-17q19 0 29-12t11-36-11-36-29-13-31 13-11 36 11 35 31 13zm181 14h-20v-20h-1q-6 12-16 17t-22 6q-17 0-28-10t-11-28q0-16 11-26t31-13l36-5v-3q0-16-8-22t-19-7q-10 0-19 4t-17 11l-12-12q11-10 23-15t26-5q23 0 34 12t12 35v81zm-20-51v-12l-30 4q-14 2-21 7t-7 16 6 17 16 6q17 0 26-11t10-27zm145 30q-7 12-18 18t-25 6q-24 0-38-17t-14-46q0-31 16-49t41-19q13 0 22 5t16 15h0v-77h20v185h-20v-21h0zm-75-40q0 22 11 35t27 12 27-12 10-31v-18q0-15-10-26t-25-10q-19 0-29 13t-11 37zm264-108q-3-1-6-1t-6-1q-10 0-15 6t-5 16v24h29v17h-29v108h-20v-108h-21v-17h21v-25q0-18 11-28t30-10q4 0 8 1t8 2l-5 16zm80 61q-2-1-4-1t-4 0q-16 0-24 13t-9 32v64h-20v-125h20v25h0q5-13 13-20t21-7q3 0 6 0t5 1l-4 18zm78 111q-28 0-44-18t-17-46q0-31 17-49t47-18q28 0 43 17t16 48-17 48-45 18zm1-17q20 0 30-12t11-36-11-36-30-13-30 13-11 36 11 35 30 13zm271 14h-20v-72q0-21-7-30t-21-9q-13 0-22 12t-9 28v71h-20v-74q0-19-7-28t-22-9q-13 0-21 11t-9 29v71h-20v-125h20v20h1q6-12 16-17t22-6 23 7 13 19q7-13 17-19t24-7q21 0 31 13t11 38v77zm166-1q-6 2-10 3t-12 1q-15 0-23-9t-8-26v-76h-22v-17h22v-31l20-6v37h31v17h-31v74q0 11 3 15t12 5q4 0 7-1t6-2l5 16zm129 1h-20v-72q0-20-8-29t-22-10-24 11-10 29v71h-20v-185h20v81h0q7-12 18-18t23-6q21 0 32 13t11 38v77zm138-58h-89q1 21 12 33t30 11q8 0 16-2t17-9l10 15q-11 7-22 10t-23 3q-28 0-44-17t-16-47 16-48 41-19q25 0 38 16t14 44v10zm-21-16q0-18-8-27t-23-10-24 10-12 27h67z' fill='%23fff'/><path transform='scale(.04)' d='M1286 850h-47v-179q0-12 1-26t2-31h-1q-3 11-5 19t-4 13l-82 204h-32l-82-202q-2-5-4-13t-5-21h-1q1 14 1 30t1 33v173h-43v-280h65l73 182q5 10 7 19t5 16h1q3-11 7-20t5-16l74-181h64v280zm86-239q-12 0-20-8t-8-19 8-20 20-8 21 8 9 20-9 20-21 7zm23 239h-46v-200h46v200zm209-12q-15 9-30 13t-31 4q-47 0-74-27t-28-74q0-49 29-79t77-30q17 0 31 4t28 12l-17 31q-10-5-20-8t-22-3q-28 0-44 19t-15 51q0 32 16 50t43 18q8 0 18-3t20-9l19 31zm150-150q-4-1-8-1t-7-1q-25 0-38 18t-13 47v99h-45v-200h45v38h1q7-20 21-31t32-11q5 0 9 1t8 2l-5 39zm125 167q-47 0-74-28t-27-75q0-50 28-78t77-29q47 0 74 28t26 75q0 49-28 78t-76 29zm2-36q28 0 42-18t14-52-14-50-42-18-42 19-15 51 15 50 42 18zm129 15 20-32q12 8 25 13t28 5q17 0 26-6t10-18q0-10-8-17t-26-11q-38-8-53-23t-15-38q0-27 21-44t55-18q17 0 33 5t30 14l-18 31q-13-8-24-12t-22-3q-16 0-25 6t-9 16 9 17 31 10q32 8 47 23t15 39q0 29-21 47t-57 17q-20 0-38-5t-34-16zm281 21q-47 0-74-28t-28-75q0-50 29-78t77-29q47 0 73 28t27 75q0 49-28 78t-76 29zm2-36q27 0 41-18t15-52-15-50-41-18-42 19-15 51 15 50 42 18zm256-229q-5-3-10-3t-9-1q-15 0-22 8t-7 24v32h46v36h-46v164h-46v-164h-34v-36h34v-34q0-31 20-49t52-18q10 0 18 2t15 4l-11 35zm139 257q-9 4-18 6t-21 1q-28 0-43-14t-14-44v-110h-34v-36h34v-49l45-13v62h48v36h-48v106q0 15 5 21t17 7q5 0 10-2t9-3l10 32zm127-17 21-36q19 12 35 17t37 4q24 0 38-10t14-30q0-18-12-28t-39-19q-43-13-63-31t-20-51q0-35 26-58t71-23q19 0 38 5t38 13l-18 37q-16-8-31-12t-30-4q-22 0-35 10t-13 28q0 16 12 25t40 18q44 13 63 32t20 54q0 37-27 60t-74 24q-24 0-47-6t-44-19zm333 17q-9 4-18 6t-21 1q-28 0-43-14t-15-44v-110h-33v-36h33v-49l46-13v62h48v36h-48v106q0 15 5 21t17 7q5 0 10-2t9-3l10 32zm124 8q-47 0-74-28t-28-75q1-50 29-78t77-29q47 0 74 28t26 75q0 49-28 78t-76 29zm2-36q28 0 42-18t14-52-14-50-42-18-42 19-15 51 15 50 42 18zm260-131q-4-1-7-1t-8-1q-25 0-38 18t-13 47v99h-45v-200h45v38h1q7-20 21-31t32-11q5 0 9 1t8 2l-5 39zm206 74h-137q1 28 17 43t42 15q11 0 26-5t28-14l20 28q-18 14-37 20t-43 6q-46 0-72-27t-26-75 26-78 69-30q41 0 64 26t23 71v20zm-44-32q0-25-11-38t-32-13q-19 0-33 14t-17 37h93z' fill='%23fff'/><defs><filter id='d' x='13.781' y='10.083' width='14.438' height='19.25' filterUnits='userSpaceOnUse' color-interpolation-filters='sRGB'><feFlood flood-opacity='0' result='m'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='.229'/><feGaussianBlur stdDeviation='.229'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.1 0'/><feBlend in2='m' result='o'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='.458'/><feGaussianBlur stdDeviation='.688'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.2 0'/><feBlend in2='o' result='p'/><feBlend in='SourceGraphic' in2='p'/></filter><filter id='f' x='13.17' y='9.396' width='15.659' height='6.188' filterUnits='userSpaceOnUse' color-interpolation-filters='sRGB'><feFlood flood-opacity='0' result='m'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='-.917'/><feGaussianBlur stdDeviation='.229'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.1 0'/><feBlend in2='m' result='o'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='-.917'/><feGaussianBlur stdDeviation='.688'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.2 0'/><feBlend in2='o' result='p'/><feBlend in='SourceGraphic' in2='p'/></filter><linearGradient id='g' x1='15.188' y1='11.008' x2='19.66' y2='31.55' gradientUnits='userSpaceOnUse'><stop offset='.271' stop-color='%23fff'/><stop offset='1' stop-color='%23DFDFDF'/></linearGradient><linearGradient id='i' x1='21' y1='11.688' x2='21.193' y2='14.649' gradientUnits='userSpaceOnUse'><stop stop-color='%2328AFEA'/><stop offset='1' stop-color='%230078D4'/></linearGradient><linearGradient id='j' x1='21' y1='11.688' x2='21.193' y2='14.649' gradientUnits='userSpaceOnUse'><stop stop-color='%2330DAFF'/><stop offset='1' stop-color='%230094D4'/></linearGradient><linearGradient id='k' x1='20.504' y1='11' x2='20.504' y2='12.375' gradientUnits='userSpaceOnUse'><stop stop-color='%2322BCFF'/><stop offset='1' stop-color='%230088F0'/></linearGradient><clipPath id='a'><rect width='22' height='22' fill='%23fff' transform='translate(10 11)'/></clipPath></defs></svg>"
			}
		},
		"shells": {
			"android": {
				"heading": "Other apps from the developer:",
				"apps": [
					{
						"app": "rapier",
						"label": "Rapier - Markdown Editor & Art",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.rapier",
								"id": "about-rapier-play"
							}
						]
					},
					{
						"app": "videoshrinker",
						"label": "Video Shrinker",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.videoshrinker"
							}
						]
					},
					{
						"app": "opusconverter",
						"label": "Opus Converter for Windows",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9N5JWRJKDSCQ"
							}
						]
					}
				]
			},
			"windows": {
				"heading": "Other apps from the developer:",
				"apps": [
					{
						"app": "rapier",
						"label": "Rapier",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9NMW4RS5L2PL"
							}
						]
					},
					{
						"app": "watercolor",
						"label": "Watercolor",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9P0C7CK0G1CM"
							}
						]
					},
					{
						"app": "videoshrinker",
						"label": "Video Shrinker",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9MZ2ZJMNSP93"
							}
						]
					},
					{
						"app": "converter",
						"label": "JPEG XL Converter",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9N1WNXSD3Z1H"
							}
						]
					},
					{
						"app": "opusconverter",
						"label": "Opus Converter for Android",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.opusconverter"
							}
						]
					}
				]
			},
			"web": {
				"heading": "Other apps from the developer:",
				"apps": [
					{
						"app": "opusconverter",
						"label": "Opus Converter for Android",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.opusconverter"
							}
						]
					},
					{
						"app": "opusconverter",
						"label": "Opus Converter for Windows",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9N5JWRJKDSCQ"
							}
						]
					}
				]
			}
		}
	},
	"aboutVideo": {
		"androidAudioConverterPlayLive": true,
		"badges": {
			"android": {
				"store": "android",
				"alt": "Get it on Google Play",
				"width": 155,
				"height": 60,
				"src": "data:image/png;base64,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"
			},
			"windows": {
				"store": "windows",
				"alt": "Get it from Microsoft",
				"width": 150,
				"height": 41,
				"src": "data:image/svg+xml,<svg width='161' height='44' viewBox='0 0 161 44' fill='none' xmlns='http://www.w3.org/2000/svg'><rect x='1' y='1' width='159' height='42' rx='4' fill='%23202020'/><rect x='.5' y='.5' width='160' height='43' rx='4.5' stroke='%23000' stroke-opacity='.1'/><g clip-path='url(%23a)'><path id='q' d='M10.3438 14.6667C10.3438 14.1604 10.7542 13.75 11.2604 13.75H30.7396C31.2458 13.75 31.6562 14.1604 31.6562 14.6667V28.5313C31.6562 30.6196 29.9633 32.3125 27.875 32.3125H14.125C12.0367 32.3125 10.3438 30.6196 10.3438 28.5313V14.6667Z' fill='url(%23g)'/><mask id='b' style='mask-type:alpha' maskUnits='userSpaceOnUse' x='10' y='13' width='22' height='20'><use href='%23q'/></mask><g mask='url(%23b)'><g filter='url(%23d)'><path d='M15.84 14.44V11.69H26.16v2.75' stroke='url(%23i)' stroke-width='1.375' stroke-linecap='round'/></g></g><g filter='url(%23d)'><path d='M20.66 18.56H16.53v4.13h4.13V18.56z' fill='%23F25022'/><path d='M25.47 18.56H21.34v4.13h4.13V18.56z' fill='%237FBA00'/><path d='M25.47 23.38H21.34V27.5h4.13V23.38z' fill='%23FFB900'/><path d='M20.66 23.38H16.53V27.5h4.13V23.38z' fill='%2300A4EF'/></g><path d='M15.84 14.44V12.38c0-.38.31-.69.69-.69h8.94c.38 0 .69.31.69.69v2.06' stroke='url(%23j)' stroke-width='1.375' stroke-linecap='round'/><rect id='r' x='16.531' y='11' width='8.938' height='1.375' fill='url(%23k)'/><mask id='c' style='mask-type:alpha' maskUnits='userSpaceOnUse' x='16' y='11' width='10' height='2'><use href='%23r'/></mask><g mask='url(%23c)'><g filter='url(%23f)'><rect x='14.545' y='11.688' width='1.986' height='3.438' fill='%23C4C4C4'/></g></g></g><path transform='scale(.04)' d='M973 425v-175h48q47 0 70 21t23 64q0 41-26 65t-69 25h-46zm20-156v137h27q34 0 53-18t19-52-18-51-53-16h-28zm205 159q-28 0-45-18t-16-46q0-31 17-49t47-18q28 0 43 17t16 48-17 48-45 18zm1-17q20 0 30-12t11-36-11-36-30-13-30 13-11 36 11 35 30 13zm251-111-38 125h-21l-26-90q-1-3-1-5t0-6h-1q0 3-1 5t-1 6l-28 90h-20l-38-125h21l26 94q0 2 1 5t0 6h1q1-2 1-5t1-6l29-94h19l25 94q1 3 1 5t1 6h1q0-2 1-5t1-6l26-94h20zm126 125h-20v-71q0-20-7-30t-22-10-25 11-9 29v71h-20v-125h20v21h0q7-12 18-18t23-6q21 0 32 13t10 39v76zm38 0v-185h20v185h-20zm113 3q-28 0-44-18t-17-46q0-31 17-49t47-18q28 0 44 17t15 48-17 48-45 18zm2-17q19 0 29-12t11-36-11-36-29-13-31 13-11 36 11 35 31 13zm181 14h-20v-20h-1q-6 12-16 17t-22 6q-17 0-28-10t-11-28q0-16 11-26t31-13l36-5v-3q0-16-8-22t-19-7q-10 0-19 4t-17 11l-12-12q11-10 23-15t26-5q23 0 34 12t12 35v81zm-20-51v-12l-30 4q-14 2-21 7t-7 16 6 17 16 6q17 0 26-11t10-27zm145 30q-7 12-18 18t-25 6q-24 0-38-17t-14-46q0-31 16-49t41-19q13 0 22 5t16 15h0v-77h20v185h-20v-21h0zm-75-40q0 22 11 35t27 12 27-12 10-31v-18q0-15-10-26t-25-10q-19 0-29 13t-11 37zm264-108q-3-1-6-1t-6-1q-10 0-15 6t-5 16v24h29v17h-29v108h-20v-108h-21v-17h21v-25q0-18 11-28t30-10q4 0 8 1t8 2l-5 16zm80 61q-2-1-4-1t-4 0q-16 0-24 13t-9 32v64h-20v-125h20v25h0q5-13 13-20t21-7q3 0 6 0t5 1l-4 18zm78 111q-28 0-44-18t-17-46q0-31 17-49t47-18q28 0 43 17t16 48-17 48-45 18zm1-17q20 0 30-12t11-36-11-36-30-13-30 13-11 36 11 35 30 13zm271 14h-20v-72q0-21-7-30t-21-9q-13 0-22 12t-9 28v71h-20v-74q0-19-7-28t-22-9q-13 0-21 11t-9 29v71h-20v-125h20v20h1q6-12 16-17t22-6 23 7 13 19q7-13 17-19t24-7q21 0 31 13t11 38v77zm166-1q-6 2-10 3t-12 1q-15 0-23-9t-8-26v-76h-22v-17h22v-31l20-6v37h31v17h-31v74q0 11 3 15t12 5q4 0 7-1t6-2l5 16zm129 1h-20v-72q0-20-8-29t-22-10-24 11-10 29v71h-20v-185h20v81h0q7-12 18-18t23-6q21 0 32 13t11 38v77zm138-58h-89q1 21 12 33t30 11q8 0 16-2t17-9l10 15q-11 7-22 10t-23 3q-28 0-44-17t-16-47 16-48 41-19q25 0 38 16t14 44v10zm-21-16q0-18-8-27t-23-10-24 10-12 27h67z' fill='%23fff'/><path transform='scale(.04)' d='M1286 850h-47v-179q0-12 1-26t2-31h-1q-3 11-5 19t-4 13l-82 204h-32l-82-202q-2-5-4-13t-5-21h-1q1 14 1 30t1 33v173h-43v-280h65l73 182q5 10 7 19t5 16h1q3-11 7-20t5-16l74-181h64v280zm86-239q-12 0-20-8t-8-19 8-20 20-8 21 8 9 20-9 20-21 7zm23 239h-46v-200h46v200zm209-12q-15 9-30 13t-31 4q-47 0-74-27t-28-74q0-49 29-79t77-30q17 0 31 4t28 12l-17 31q-10-5-20-8t-22-3q-28 0-44 19t-15 51q0 32 16 50t43 18q8 0 18-3t20-9l19 31zm150-150q-4-1-8-1t-7-1q-25 0-38 18t-13 47v99h-45v-200h45v38h1q7-20 21-31t32-11q5 0 9 1t8 2l-5 39zm125 167q-47 0-74-28t-27-75q0-50 28-78t77-29q47 0 74 28t26 75q0 49-28 78t-76 29zm2-36q28 0 42-18t14-52-14-50-42-18-42 19-15 51 15 50 42 18zm129 15 20-32q12 8 25 13t28 5q17 0 26-6t10-18q0-10-8-17t-26-11q-38-8-53-23t-15-38q0-27 21-44t55-18q17 0 33 5t30 14l-18 31q-13-8-24-12t-22-3q-16 0-25 6t-9 16 9 17 31 10q32 8 47 23t15 39q0 29-21 47t-57 17q-20 0-38-5t-34-16zm281 21q-47 0-74-28t-28-75q0-50 29-78t77-29q47 0 73 28t27 75q0 49-28 78t-76 29zm2-36q27 0 41-18t15-52-15-50-41-18-42 19-15 51 15 50 42 18zm256-229q-5-3-10-3t-9-1q-15 0-22 8t-7 24v32h46v36h-46v164h-46v-164h-34v-36h34v-34q0-31 20-49t52-18q10 0 18 2t15 4l-11 35zm139 257q-9 4-18 6t-21 1q-28 0-43-14t-14-44v-110h-34v-36h34v-49l45-13v62h48v36h-48v106q0 15 5 21t17 7q5 0 10-2t9-3l10 32zm127-17 21-36q19 12 35 17t37 4q24 0 38-10t14-30q0-18-12-28t-39-19q-43-13-63-31t-20-51q0-35 26-58t71-23q19 0 38 5t38 13l-18 37q-16-8-31-12t-30-4q-22 0-35 10t-13 28q0 16 12 25t40 18q44 13 63 32t20 54q0 37-27 60t-74 24q-24 0-47-6t-44-19zm333 17q-9 4-18 6t-21 1q-28 0-43-14t-15-44v-110h-33v-36h33v-49l46-13v62h48v36h-48v106q0 15 5 21t17 7q5 0 10-2t9-3l10 32zm124 8q-47 0-74-28t-28-75q1-50 29-78t77-29q47 0 74 28t26 75q0 49-28 78t-76 29zm2-36q28 0 42-18t14-52-14-50-42-18-42 19-15 51 15 50 42 18zm260-131q-4-1-7-1t-8-1q-25 0-38 18t-13 47v99h-45v-200h45v38h1q7-20 21-31t32-11q5 0 9 1t8 2l-5 39zm206 74h-137q1 28 17 43t42 15q11 0 26-5t28-14l20 28q-18 14-37 20t-43 6q-46 0-72-27t-26-75 26-78 69-30q41 0 64 26t23 71v20zm-44-32q0-25-11-38t-32-13q-19 0-33 14t-17 37h93z' fill='%23fff'/><defs><filter id='d' x='13.781' y='10.083' width='14.438' height='19.25' filterUnits='userSpaceOnUse' color-interpolation-filters='sRGB'><feFlood flood-opacity='0' result='m'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='.229'/><feGaussianBlur stdDeviation='.229'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.1 0'/><feBlend in2='m' result='o'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='.458'/><feGaussianBlur stdDeviation='.688'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.2 0'/><feBlend in2='o' result='p'/><feBlend in='SourceGraphic' in2='p'/></filter><filter id='f' x='13.17' y='9.396' width='15.659' height='6.188' filterUnits='userSpaceOnUse' color-interpolation-filters='sRGB'><feFlood flood-opacity='0' result='m'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='-.917'/><feGaussianBlur stdDeviation='.229'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.1 0'/><feBlend in2='m' result='o'/><feColorMatrix in='SourceAlpha' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0' result='n'/><feOffset dy='-.917'/><feGaussianBlur stdDeviation='.688'/><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.2 0'/><feBlend in2='o' result='p'/><feBlend in='SourceGraphic' in2='p'/></filter><linearGradient id='g' x1='15.188' y1='11.008' x2='19.66' y2='31.55' gradientUnits='userSpaceOnUse'><stop offset='.271' stop-color='%23fff'/><stop offset='1' stop-color='%23DFDFDF'/></linearGradient><linearGradient id='i' x1='21' y1='11.688' x2='21.193' y2='14.649' gradientUnits='userSpaceOnUse'><stop stop-color='%2328AFEA'/><stop offset='1' stop-color='%230078D4'/></linearGradient><linearGradient id='j' x1='21' y1='11.688' x2='21.193' y2='14.649' gradientUnits='userSpaceOnUse'><stop stop-color='%2330DAFF'/><stop offset='1' stop-color='%230094D4'/></linearGradient><linearGradient id='k' x1='20.504' y1='11' x2='20.504' y2='12.375' gradientUnits='userSpaceOnUse'><stop stop-color='%2322BCFF'/><stop offset='1' stop-color='%230088F0'/></linearGradient><clipPath id='a'><rect width='22' height='22' fill='%23fff' transform='translate(10 11)'/></clipPath></defs></svg>"
			}
		},
		"shells": {
			"android": {
				"heading": "Other apps from the developer:",
				"apps": [
					{
						"app": "rapier",
						"label": "Rapier - Markdown Editor & Art",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.rapier",
								"id": "about-rapier-play"
							}
						]
					},
					{
						"app": "opusconverter",
						"label": "Opus Converter",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.opusconverter"
							}
						]
					},
					{
						"app": "videoshrinker",
						"label": "Video Shrinker for Windows",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9MZ2ZJMNSP93"
							}
						]
					}
				]
			},
			"windows": {
				"heading": "Other apps from the developer:",
				"apps": [
					{
						"app": "rapier",
						"label": "Rapier",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9NMW4RS5L2PL"
							}
						]
					},
					{
						"app": "watercolor",
						"label": "Watercolor",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9P0C7CK0G1CM"
							}
						]
					},
					{
						"app": "opusconverter",
						"label": "Opus Converter",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9N5JWRJKDSCQ"
							}
						]
					},
					{
						"app": "converter",
						"label": "JPEG XL Converter",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9N1WNXSD3Z1H"
							}
						]
					},
					{
						"app": "videoshrinker",
						"label": "Video Shrinker for Android",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.videoshrinker"
							}
						]
					}
				]
			},
			"web": {
				"heading": "Other apps from the developer:",
				"apps": [
					{
						"app": "videoshrinker",
						"label": "Video Shrinker for Android",
						"links": [
							{
								"store": "android",
								"url": "https://play.google.com/store/apps/details?id=app.videoshrinker"
							}
						]
					},
					{
						"app": "videoshrinker",
						"label": "Video Shrinker for Windows",
						"links": [
							{
								"store": "windows",
								"url": "https://apps.microsoft.com/detail/9MZ2ZJMNSP93"
							}
						]
					}
				]
			}
		}
	}
});
