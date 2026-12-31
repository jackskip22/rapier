// SPDX-License-Identifier: AGPL-3.0-only
// The reader is PP-OCRv6 tiny (a detector, a recogniser, and Metrika Labs' Cyrillic recogniser, all Apache-2.0) on a kernel of

import {_rapierUnicodeFold} from '../kit/find-fold.mjs';

export const OCR_MODEL = 'PP-OCRv6 tiny';
export const OCR_VERSION = 'ppocrv6-tiny-0.1.0+rapier-3';
const OCR_READS = 3;
const OCR_ORIGIN = 'https://rapier.website/plugins/ocr/';
export const OCR_FILES = Object.freeze([
	Object.freeze({name: 'wasm', flat: 'ocr-3-kernel.wasm', url: OCR_ORIGIN + 'ocr-3-kernel.wasm', path: 'images/ocr/kernel.wasm', bytes: 4822, sri: 'ILfB2tHJwO7HTYhlpJbVEySMYad0nrUpWj/GoDqhiQiAXGoL+Yt9c+8lTrceq+9o', licence: 'AGPL-3.0-only'}),
	Object.freeze({name: 'detector', flat: 'ocr-3-detector.bin', url: OCR_ORIGIN + 'ocr-3-detector.bin', path: 'images/ocr/detector.bin', bytes: 867057, sri: 'b+rMFH4ClKUaEuyYR5FC7CeV2Sk+40ac6mQZWg47Wk3tJQtSFrY8Jg9o3JrTDmqz', licence: 'Apache-2.0'}),
	Object.freeze({name: 'recogniser', flat: 'ocr-3-recogniser.bin', url: OCR_ORIGIN + 'ocr-3-recogniser.bin', path: 'images/ocr/recogniser.bin', bytes: 1353508, sri: 'yO2zgYnKKYvWk3gI/hYSXAAXaNSVe7Mvkzj+0Z7bnLneEoVecxP0/SM2E5QwCj/N', licence: 'Apache-2.0'}),
	Object.freeze({name: 'cyrillic', flat: 'ocr-3-cyrillic.bin', url: OCR_ORIGIN + 'ocr-3-cyrillic.bin', path: 'images/ocr/cyrillic.bin', bytes: 808317, sri: '+CNZp310SxdZVNSHy/FGJl4lotvwme2YY0GqCVqQHEjJ0OZQbulj8Ra6DPCJlMfG', licence: 'Apache-2.0'}),
	Object.freeze({name: 'notice', flat: 'ocr-3-NOTICES.txt', url: OCR_ORIGIN + 'ocr-3-NOTICES.txt', path: 'images/ocr/NOTICES.txt', bytes: 12746, sri: 'qZO+NSikW5ngP+nanH/0JnMU01VHL8P4rMcgbzh60Xn3cPe0uX0EsgCFfACocOjj', licence: 'Apache-2.0'}),
]);
export const OCR_LATER = Object.freeze({
	larger: Object.freeze({name: 'larger', flat: 'ocr-3-larger.bin', url: OCR_ORIGIN + 'ocr-3-larger.bin', path: 'images/ocr/larger.bin', bytes: 3298797, sri: 'P8eyPXqyVZuwe86hFRdwJ5E+jOSejPrF2wQNgXwGN50myK+OeL+fJ0xu/ISNvefk', licence: 'Apache-2.0'}),
	latin: Object.freeze({name: 'latin', flat: 'ocr-3-latin.bin', url: OCR_ORIGIN + 'ocr-3-latin.bin', path: 'images/ocr/latin.bin', bytes: 98410, sri: 'MF3fL/xNAsQkBOVBoGjNK2PKJOCwtw0R408+c6z8NA8zo3SnTNYCQ8XeOMmdxLWp', licence: 'Apache-2.0'}),
	japanese: Object.freeze({name: 'japanese', flat: 'ocr-3-japanese.bin', url: OCR_ORIGIN + 'ocr-3-japanese.bin', path: 'images/ocr/japanese.bin', bytes: 832088, sri: 'DK3+JxepsCHJzIXRvSIfkGW7nomI0yAbVP9q23bwGN0daDvoFFqovWMczH2tKgQo', licence: 'Apache-2.0'}),
	chinese: Object.freeze({name: 'chinese', flat: 'ocr-3-chinese.bin', url: OCR_ORIGIN + 'ocr-3-chinese.bin', path: 'images/ocr/chinese.bin', bytes: 750965, sri: '3IEqEpRkjLYKaAIUIBho+W3R14HYmgInsIpKppFcE+7J6t9eqf0vEhc2KsY+AMkX', licence: 'Apache-2.0'}),
	korean: Object.freeze({name: 'korean', flat: 'ocr-3-korean.bin', url: OCR_ORIGIN + 'ocr-3-korean.bin', path: 'images/ocr/korean.bin', bytes: 3661529, sri: 'p+2tXD5Sx7Y713A14/CxLoZUodWUXi4oI9m2wbkTwHLOLXXHGbZ4gqQioZqCqMjF', licence: 'Apache-2.0'}),
});
export function ocrLater(languages = []) {
	const speaks = code => languages.some(language => new RegExp('^' + code + '(?:-|$)', 'i').test(language));
	return ['larger', 'latin', ...(speaks('ja') || speaks('zh') ? ['japanese'] : []), ...(speaks('zh') ? ['chinese'] : []), ...(speaks('ko') ? ['korean'] : [])].map(name => OCR_LATER[name]);
}
export const OCR_TRANSFER_BYTES = 3035571;
export const OCR_READING = Object.freeze({limit: 960, thresh: .2, boxThresh: .4, unclip: 1.4, floor: .5, batch: 6, doubt: .95, unsure: .92});
// SCOWL English word list (tiers 10-20): Copyright 2000-2018 Kevin Atkinson, MIT/public-domain components.
export const OCR_LEXICON = "Aa#ardvark#bandon*ed*ing*s$breviate-d-s,ing-on/s$ideDlitiesGyCle$normal+ly$olish*ed+s*ing(tion%rt(ed(ing)on(sDutDve$roadCsence(tDoluteIly&rb)ed)ing)s%tract+ion%urdCuse(d(s&ing(ve$ysmalBcademic+s$celerate&nt)sEptGable*nceGedGingGsEss)ed*sGible*ngDidentIalKly+s%ommodate-ion(panied-s+y,ing)lish-ed.s-ingErd)anceGedGingJlyGsEunt*ant-s*ed*ingHs%umulate-d-s,ingEracyGte+ly&sation-s(e)d)s(ing(tom+ed+ing+s$eChieveHd*ment.sHsGing$id$knowledge.d.s-ing$orn%ustic$quaintanceEireHdHsGing(sition$ronym*sEssCtDedDingEonGs&vate+d+s*ingFe)lyFitiesHy%or(sDsDualGly$ute#dapt(ation(ed)r(ing(or(sCdDed%ict)ed)ing*ve)sEngEtionIal-ly+sDressHedIsHingDsCequate+ly$here)d)s(ing$jacent%ectiveDust)ed)ing)ment-s)s$minister-ed-ing-sIration/ve&rable)tion(e&ssionEtFsFtedIlyGingCoptFedFing)onFs$ult(sCvanceHdHsGingFtage,ousJs%ent)ure,s+ous&rse*ly(tGiseJd,ment0sJsIing)sDice&sableFeGd)r*sGsFing(or*s*y%ocate+d+s*ing#erial$sthetic,allyBffairGsDectGedGing*onGsDord$orementionedCraidCterFnoon,sFwardJsBgainFstCe%d%ingDncy&da&t(sDs$gressive$ingCo%nyCreeFdFingFment,sFs%iculturalBheadBid%ed%ing%sCmDedDingDsCr%craft%port#kinBlarm(ed(ing(s%s$beitDum(s$cohol*ic$ert$gebra*icDorithmJsCias(es%en(s%gn(ed(ing(ment(s%keDveCl%egation-s(e)d*ly)s(ing&rgic&viate%iance&es%ocate+d+s*ing+on-sEw(able)nce,sFedFingFs%yCmostConeEg(side%ud$pha(bet+ic-alCreadyCsoCter(ation-sFedFingFnateIiveLlyLsFsDhoughDogetherCwaysBm$ateur%ze(d(s&ing*ly$bassador%er%ient&guities+yGous&tious$end(ed(ing(ment(sCongFstDuntGs$p%le&ifierCuseFd(mentFsEingBn$agramDlog)ousGue)y&yse*d*s)ingHs)t(ze*d*s)ing%rchy%tomy$cestor+sDientCd$ecdote+s$gel(s&rDle(sDry%uishCimal)s$niversaryDounce+dIment/s+s*ingEy(anceFedFingFsDual)ly$omalies)yDnymous%rak)sDtherCswerGedGingGs$thology%icipate-d-s,ing-on&dote&que&social$xiousCyDbody%howDoneDplaceDthingDwayEhereBpart%thetic(yCologiesHse,d,s+ingHze,d,s+ingGy%strophe$pal(l)ed)ing,ly)s(s&ratus,esFentIlyDeal)ed)ing)sFrGance-sGedGingGs&nd)ed)ing*x)s%lauseEe&icable*nt,sHtionLsFedGsEyFing%oint*ed*ing*ment.s*s%raisalEeciateKdKsJing-onEoach+ed,s+ingFpriate.lyFvalGeHdHsGing(ximate.ly-ion$t#rbitrarilyIy$c%ade&ne%h&aic&itecture(ve*d*s)ingCeDaEsDn't&a$guable*yEeFdFsEingEmentIsCise(nFs&ingDthmeticCm%ed%ing%sDy$oseDundCrangeHdHmentLsHsGing&y(s%est)ed)ing)s%ivalFeGdGsFing%ogance*t&w(s$seCtDicleHsEficial-lyEst)ic)s%sBs$cend)ed)ing)s$h%amed%can%esCideCkDedDingDsCleepCpectGs$s%ault%emble+dIr+s*ingHy&rt)ed)ing*on)s&ss)ed*s)ing)ment&t(s%ign)ed)ing)ment-s)s&st)anceIt)ed)ing)sDociateJdJsIingJon.s&rt)ed)ing)sDumeGdGsFingFption-sEreGdGsFing$terisk+s%ronomer-s+y$ynchronousBtCe$heism)t*s$lasCmosphere,ic$om&ic&s$rocities*yCtachGedGing)mentFk)ed)ing)s&inDemptHedHingHsEnd)ance+tGedGingGsFtion,sDitude+s%orney+sDract*ed*ing+onIve*s&ibute,d,s+ing#udibleEence+s&o$nt$thenticEor)isation+e,d,s+ingHtiesIy*zation+e,d,s+ingGs%obiography&mate+d+sHicJally+ngFobile-sDumn#vailabilityHleCerageCoidFedFingFs#wait(ed(ing(sDkeDrd(ed(ing(sEe(nessDyCful(lyCkward#x$e%s$iom(s%s!babies%yCck&boneEedEground-sEing&logEs(pace&wardIs%teria*umCd%geDly$ffle)d)s(ing$g%gage%s$ke&d&s%ingClance*d*s)ingDl&et&ot&sCn%al&na)sDd&s&wagon(idth%gDk&rupt&s%ned(r&ing%sCr%e&ly%gain%k&ed&ing&s%oque%red(l&ier*s(ng(ster,sDsCseEd&mentEs%h&ed(s&ingDicFally(sEngEs%ket%s&es%tard*s$t%ch%h&room&s%teriesGy&le$ud$yBe$ach%m%n&sDr&d(ed(ing(sEingEs%st(s%t&en&ing&sDutiful,ly(yCcameEuseDomeGsFingCd%room%s$efDn%r&sCforeGhand$gDanDin(ner+sGingFsDunChalfEve)d)s(ingGorHurDindCing(s$lief)s(vableGeHd*r+sHsGing%l&sDong)ed)ingGs&vedEw%t$nch%d&ing&s%eath&ficialGtHs%t$sideGsDtCt%aDsDterEingDween$wareCyond#ias&ed(s&ing$ble&ical$cycle*sCdDdingDsCgDgerFst%ot(ed(ryCll&fold&ion*s&s$nDaryDdEingEs$ochemistry%graphy%logical*st,sGy$rd&s%th(day$scuit*s%hopCtDeEsDing%mapDsDten(rCzarreBlack(board(mail(s%de(sDme(d(s&ingDnk(et(s%st(ed(ing(s%tant*ly$ess(ed)s(ing%w$ind(ly&k%ss$obDck(ed(ing(s%od(yDw&ing&n&sCue&s%rbBoardFsDt&s$b%sCdiesDy$g%ged&ing&le)s%s%us$il&ed&ing&s$ld%t$mb&ed&ing&s$nd%e&s%usCok&ed&ing&letEs(hop+s(tore%m%stDt&s$rder)lineDe&d(om&s%ing%nEeDrowGedGingGs$ssCthEerGedGingGsDtle)sEomCught%nceEd(aries*y(s%t$w%lCxDesCy%sBracket*ed*ingHs%in(s%ke(sDnchGesEd(ed(ing(s%ss%veCeach&dEk(down(fastFingFs&th)e*d*s)ing%d%ed(ing(s&ze%thren$ick(sDdge)sDefFly%gadeEht)er*st)ly)ness%lliant,lyDngFingFs$oadFcastJingJs(lyDkeFnDther*sDughtDwn&se)d)s(ing$ush%tal#ubble$ckEet&sCdgetCffer)ed)ing)sCg%ger)sDsCildFingIsFsEt$lb&sDk%l&etGin)s$mp$nch%dle$rden%eaucracyDiedFs%n&ed&ing&s&t%st(ing(sDyEingCs%es%hDiness+es%tDyCt%terEon)sCy%er(sDingDsBy$e$passCteEs!cabbage%inet%le(d(s&ing$ffeine$ge$ke&sClculate,d,s+ingJonLs+or)us%endarDlEed(rEingEs%m$mDe&ra)s%pEaign+ed+ing+s&s&usCnD't%cel)ed)ing)led*ing)s(rDdidate,sDnot%onical%s%t$p%abilities,yFleEcityDital*ism,t*s%sDtain&ure*d*s)ingCr%bonDdEboardEsDe&d&er)sEfulHly&lessEs%ing%pet%riageFed)rGs&ot)sEyFing%s%toon*s&ridge,sCse&dEs%h%ingDsette+s%t&ing&le&s%ualCtDalog*sHue,s&strophicDchFesFing%egoricallyIesHy&r(ed(ing(s%hedral&olic%s%tleCught%sal)ityEeFdFsEing%tion$ve&atBease(d(s&ing$iling$lebrate,d,s+ing,onDl&s&ular$nsor)ed)ing)s*hipDtEer)ed)ing)sEral*lyFe)d)s(ing&uriesGy$remonyDtainHly*ty&ificateBhain(sErFman(s%lk&lenge,d,s+ing%mber&pagne(ionDnce)llorGsEgeGd)overGsFingEnelHsDos&tic%p&el&sEter*sDrEacter,istic1sJsEgeGdGsFing&itable)ies)y&m(ed(ing(sEs&t(er(s%se(d(s&ing%t&s&ted(ingCeapFerGst(ly&t(ed(ing(sDckFed)rFingFs%ek&r(ful(s&seDmical+s(st*ry*sDqueGd)rGsFing%ss&t(nut%w&ed&ing&s$icken*s%efDld(hood(ishFrenDpEs$ocolateDice)s&rDoseGsFing%p&ped(ing&s%ral&d&usDseFn$uck(ed(ing(s%nk(sDrch)es#ider$garette$nema$rcaEle)sEuit*ry*s(lar*te,d,s+ingJonFmstanceMs$te&d&s%ies&ngEzen*sDy$vil(ian)sation*e+d+s*ing)zation*e+d+s*ingBlaimFedFingFs%rification*ed+sGy*ing(ty%sh(esEs(edGs(ic*al*s)fication+ed,s*y+ing)ng%use)sCean(ed)r*s)st(ing(ly(sEr(anceFedGrGstFingFlyFsDver)er*st$ick%ent)s%ff%mate&b(ed(ing(s%nic)al%p&ped(ing&s%queCock(s%g%ne(sDseFdFlyFrFsGt(tEing&ure%th(e)d)s(ing%ud(sCub&sDe&s%msy%ster*s#oach%l%rse%st%t&s$bbler*sCdeEdEsDingCffee$herent$in&cide+nce&ed&ing&s$keCld%laborationFpse+d+s*ing(r(te*d*s)ing&eague,sFctHedHingIon-s+veHsFgeHs%on(yEr(ed(ingFsEur)ed)ingGsDumn)s$mbatEinationLsGeHdHsGingDe&dyEs%fort*able-y%ic(sEng%maFnd*ment.sHs(s&enceGt*ary+tor.sHedHingHsFrcial-lyEission-ed-ing-s(tGment-s)s)tedIe,s*ing&odityFnGly)s&unalGicate.d.s-ingLonNs*sm+t,s*tiesIy%pact(nies*onGyFrable*tiveLlyGeHdHsGingHson-s(ssionFtibilityIle&el)led*ing)s(nsate,ion(te*d*nce+t*s)ingHtion,ve+or-s&ilation)e*dHr+s*s)ing&lacentGinIedIingIsItJs(ement-aryGteIdIly+nessIsHing+onGxHityFicateKdKsJing-on/s)ment(yEonentJsFseHd*r+sHsGing*teIion(und&rehend,sible.onLve)ss+ed,s+ing,on(ise+d+s*ingFomise&ulsionHory(tation.alGeHdHr+ise.d.s-ing,ze.d.s-ingIsHsGing$n%catenate.d.s-ing&eal*ed*ing*s(de(ivable-y*e+d+s*ing(ntrate.d.s-ing.onFpt*ion*s*ualFrnHedHingHs)t*o*s&ise&lude+d+s*ingGsion-sErete&ur)rently%demn*ation*ed*ing*s(nse+d+s*ingEition,al,ed,ingJs&om(ne&uct*ed*ing*or*sDference-s(ss&idenceIt,ial/ity(guration0s+e,d,s+ing(ne*d*s)ingFrm*ationHedHingHs&lict+ed+ing+s&orm&ront+ed+ing+sEuseHdHsGingHon%gest*ed*ing+on*s&ratulate.ions%jecture&unctionDnectHedHingIonKs*orHs&otation.s%science)ous,ly,ness&ecutive(nsus)t*ed*ing*sFquenceLs,tKly(rvation-ve/sEiderIableLy,teKion0sIedIingIsFst*edIncyJt-ly*ingHs&olation)e&picuous)racyEtant+ly+s(ituency-t.s+te-s,ion/al(rain,ed,ing,sJtKsGuct,ed,ing-on/s-ve,s&ult*ancy,t-s+tion*ed*ing*s(me*d*r*s)ingGptionDtact*ed*ing*sFinHed+rHingHs&emplate.d.s-ing*orary*t(ndGt*ion,usHs(stFxt*s&inent,al)ualJlyItion/sHeIdIsHing+tyHousKly*um&our&raceptionHt+ed+ing+s)dict-ed-ing.on-ory-sGryGst)ventionFibute-d-s,ingKonMs,or.s)ve+d+s*ingFolHled,r-sIingHs)versial-y%venienceJt-lyGtionKalKsFrsation/s*e+ly*ion-sGt*ed+r*ing*s(y&ict*ed*ing+on-s*sFnceIdIsHing-ly$ok&ed&ie)s(ng&s%l&ed&ing&s%perate+ion%rdinate-s,ionCpe&d&sDiedFs&ng%perDyEing&rightCre%nEerGs%porate+ion&se)sDrectHedHingIon-sHlyHs(late+ion(spond-ed.nce/t-ing-s&idorEuptHedHing+onHs$smic&ologyDt&edEing&lyEs%y$tton$ughDldFn'tDncil*s&sel*ed*ing*led+ing*sEtFedGr*example*part.sFing(less(riesGy*sideFsFyDple)d)s(ing%rage&ierEseGsEt(esy(s%sinCver(ageFedFingFs$w%s$zy#rack(ed(ing(s%ft%mp(ed(ing(s%pDshFedGsFing&s%wl(ed(ing(sDzy$eamEteGdGsFingGon)ve(orFure+s%dibility)leFt)s%ed&p%w$icket%ed&s%me(s&inal+sDsisEpFs%teria*on&icGal)ise,d,s+ingIm,s*ze,d,s+ing)s$op&sDss(ed)s(ing(road,s(word%wd(ed(ing(s&n$ucial%de%el(ty%ise)d)s(ing%nch)ed*s)ing%sh(ed)s(ingCy%ing%ptic%stal*sBs#ube%ic$ckoo$ddly$e$lprit%t&uralGe*s$mbersomeDmingDs%ulative$nningCp%board%sCre&d&s%ing&osityFus*ly%ly%rencyGtHly&iculum&y%seEor%tain*s%ve(s$stard&om)aryGer+s)sCt%eDsDtingBycle(dFs&ing(st*s$linder$nic(al!daftCilyCmageGdGsFing%n&ation&ed&ing&s%p$nce(d(s&ingDgerGous,ly)sCre&d&s%ingDk&ness%ling$sh&ed(s&ingCtaEbase+sDeEdEsDingDum$ughter$wnCy%lightDs%timeBead&line(y%fDl&er)sEingEsEtDrDth(s$batableFe)d)s(ing%t%ug(ged*r)ing(sCcade)s&yDentDideGdGsFing&malEsionIs%k%laration.sGeHdHsGing&ine*d*s)ing%ode)d)s(ingDrease+d+s*ingCdicateIdIsHingDuce)d)s(ing(tion,s$ed&sDmEedEingEsDp&er(stElyCfault*s%eat)ed)ing)s&ct)ive)sEnce(d)ed)ing)sFse)ive%iciencies,yEneGdGsFingGteIlyHionKsIve%y$generate%radation)e*d*s)ingEeeGs$ityClay(ed(ing(sDeteGdGsFing)onDiberateKly&cate(ious&ght*ed*ful*ing*s&mitersEverHedHingHsHy%ta%usionCmand)ed)ingGs%ented%ise%ocracyHtic-ally&lish+ed,s+ingEnstrate.d.s-ingLon0s$nied(s%ominator&te)s%se&ity%tist%y&ingCpartment-al-s)ureDend)antGed*nce+tGingGs%osit%ress*ed+s*ing+on&ive*d*s)ingDth(s%uty$range*d*s)ing%ivativeFeGdGsFing%ogatory$scend*ed*ing*sEribeIdIsHingGptionLs,ve%ert)ed)ing)s(ve*d*s)ingDign)ate,d,s+ingGed*r+sGingGsErableFeGdGsFingDk&top%pairEerate,ly&iseFte%tination)e*d*s)ingEroyHedHingHs(uction,ve$tach)ed*s)ingEilGedGingGsDect)ableGedGing*on*ve)orGs&r(minationIeJdJsIing(rent%ract$vastate,d,s+ingDelopHed+r,sHingHment.sHs%iationEceGs&l&ous&se)d)s(ing%oidEteGdGsFing#iagnosis*tic-s&onal&ram*s%l&ect*s(d&ing*s&led(ing+s&og)ue&s%meter%ry$ce%tate)or+ship&ionariesJyCdDn'tCeDdDs&el%tCffer)edHnceKsIt,ial.teJly)ing)sEicultJiesJy$g%est%gingDitFalFs%nity%s$lemma$m%ension,al,s$ne&d&r&s%ingDner$p%lomatic$reEctGedGingHonJs*ve,sGlyGor+ies+sIyGs%tEy$sable*d*s)ingEdvantage/sEgree+d+ing+ment+sEppearJedJingJs)oint-ed-ing-ment-sEster+s)rousDc&ard*ed*ing*s&harge&iplinaryJe&laimer&o(nnect-ed-ing-s)tinue.d.s-ingFunt+sGrageKdKsJingFverIed+iesJngIs+y&repancy)te*ion(iminate/d/s.ing/onEsEussHedIsHingIonKs%ease*s%guise+d+s*ing(st*ed*ing*s%h&es&onestDkDlike*d*s)ing%mal&iss*ed+s*ing%orderDplayHedHingHs&osable*l)e*d*s)ing*tion&ute%regard&upt*ion%sertation&imilarDtance+sGt(stefulEinctIion.s,veIlyGguish.ed/s.ing&ort*ed*ing+on*s&ract+ed+ing+s(ess+ed,s+ingFibuteKdKsJingKonGctEurb*anceHedHingHs$tchDto$ve&d&rse)ity(t)ed)ing)s&sDideGdGsFing&ne(gEsion+s%orceBo$ctor)s&rineDument+aryJtionIedIingIs$dgeCeDsEn'tCg%ma%sCing$leDlar)sCmain%estic%inant)te+d+s*ing$nD't%ate)d)s(ing)on+sDe%s$om&ed&ing&sDrEs$se&s$t%s%ted&ingCuble)d)s(ingEtFful(less(sCwn&hill&right&stairs&wardsCzenFs#raft(ed(ing(s%g&ged(ing&on&s%in(ed(ing(s%ma(tic+ally%nkDstic*ally%ught*sDw&back+sEing*sEnEs$ead(ed(ful(ing(sEm(ed(ing(s(t&ry%ss(ed)s(ingDw$ied&s%ft%llDnk(ing(s%p&ped(ing&sDve(lFnFrGsFsEingCopEpedFingEsDve%wn(ed(ing(s$ug&s%m&s%nk(enCy%ing#ualCbious$ck&sCe$ff$g$ll%yCmb%myDp&ed&ing&s(ter$plicate,d,s+ing,on$rationDing$st&bin&y$tiesDyBying$namic*ally*sAeach$ger(ly%le$rDlierGstEy%n&ed&ing&s%sDthCseDierFstElyDt&ernDyCtDen&rDingDs#ccentric$ho&ed(s&ing$ological)yDnomic+al-ly+s*esGyBdge&sCitEedEingFon*sEor)ialGsEs$ucate*d*s)ingHonJalBffectGiveJly,nessGs%iciencyIt,lyDortGs#gg%s$o%s#hBight(een(hCther#laborate$derlyCectFedFingGon+s(oral+teFric+al+ity)onIic-allyKsFs%gantDment*aryHs%phant+sDvator+s&en$igible%minate,d,s+ing%te&istCseEwhere#mCbarrassJedKsJing,ment%ed(ded)ing(s$erge)dGncy)s(ing$inent*ly%t$otion*al,ly*sCphasis+e,d,s+ing*ze,d,s+ing%ire(ical%loy)edHe+s*r+s)ing)ment)s%tied)sEy(ing$ulate)ion)or+sBnable)dGs(ing$close*d*s)ing%ode)d)s(ingEunterJedJingJsFrageJd,mentJsIingCd%eavor*urEdDing)s%less*lyDs$emiesEy%rgy$force*d*s)ing$gage)d)s(ing%ineGerIedIingIs)s$hance*d*ment*s)ingCjoy(able(ed(ing(ment(s$large*d*s)ing%ighten,ed,ing,ment,sCormous+lyDugh$quire*d*s)ies*ng)yCsureGdGsFing$tail)sDerFedFing(priseFs(tain,ed,ing,ment,s%husiasm,ticDireGly)ty&tiesFleHdHsGingFyDranceEiesEy$velope+sDironment.al.s&sage+d+s*ing%y#pic%sode*sBqual(ityFly(s&te(ion+s%ilibrium&pFment(ped)ing(sEvalent-s#ra%se(dFr(s&ing$goCr%oneousErFsBscape)d)s(ing$otericCpecially$say(s%enceFtialJlyCtablishJedKsJingJment0s&teDimate+d+s*ing+on#ternal(ity$hic(al(s%nic$ymology#valuate+d+s*ing+onCenEedEingHs&lyEsEtFs(ualIlyDrEyFbody(dayFoneFthingFwhereCidence)t*ly%l&s$olution,ary&ve)d)s(ingBxactFly%ggerate-d-s,ing%m&inationGeHd*rHsGingEpleHs&s$ceed)ed)ing,ly)sEllentEpt)ed)ingHon,al.lyJs)sEssGive,lyDhange+d+s*ing%ite)d)ment)s(ing%lamationEudeHdHsGing(sionHve,lyDuse)s$ecutableGeHdHsGing*on*ve%mptDrcise+d+s*ing$haust*ed*ing+ve*s%ibit*ionCistFedGnceFingFs%t&ed&ing&s$oticCpandGedGingGsFsionDect)ation.sGedGingGs&dition&nditureFse*sGiveErienceKdKsJingGmentKal/ly.tion-ed-ingKsFt)iseGs%ire)d)s(ing(yDlainHedHingHsFnation.s+oryEicit+ly&ode*d*s)ing(it*ation*ed*ing*s(ration)e*d*s)ing(sion,s*ve%onential&rt&se)d)s(ing(ureDressHedIsHingIon-s*way-s$tantDendGedGingGsFsion,sHve,lyFt)sErnal+ly%inctionDraFct*ed*ing+on*s(neous(ordinarily/y(sEemeHly*s)istByeDs&ight!fabricCce&d&s%ilitateHiesHy&ngDtEor)iesGs)yEs&ual*ly%ulties)yCilEedEingEsEure*s%nt(er)stDr&er(stEly&ness&yDth(ful$keCll&acious)yEenEingEsDse$meDiliar+ity)esFy&neDousCnDcy%s%tasies)tic)yCr%ce%e&wellDm&er)sDtherGst$scinate,d,s+ing(stDhion*able*ed*ing*sDtEerFst$tDalDeDher)s%uous$ucetDltFs(yCvor(able(ed(ingGte+s(sEur)able)ed)ingHte,s)sBear&ed&ing&s%sibilityGle%tEure*dHs)ingCdDeral$e%bleDdEbackEingEsDlEing*sEs%sDtCll&ow)sDt$male)s%inist+s$nce%der)s$stival$tch$verCwDerEst#iber(s%re(s$ction*al$ddle)d)s(ingCeldFs%rce$fteen&h&yCght(er(ing(sDure)dGs(ingCleEdEsDingDlEedEingEsDm&ed&ing&s%ter)ed)ing)s&hyCnal(ise+d+s*ing)ze+d+s*ingFly(s&nce*sGial,lyDdEing*sEsDe&d&r&s(tDgerGs%ingEshGedHsGingEteCre&d&s&work+s%ingDmEly&sDstFlyCscalDh&edFs&ingCtDsDtedEingCve&rCxDedEsDing$zzyBlag&ged(ing&s%me(sDshFedGsFingDtDvorFur%w&ed&ing&s$eet%shDw%xibilityGleCiedEsDght%p&ped(ing&sCoatFedFingFs%od(ed(ing(sEr(s%ppy%urDw&ed(r)s&ingEn&s$uctuation.s%ent%ffy%id%sh(ed)s(ing%teCyDing#oam$cus$g$ld&ed(r)s&ing&sDkEsDlowGed*r+sGingGs$nd%t&sCod&s%l&ed&ing(sh&sDt&ball&note+sCr%bade&id)den*ing)sDceFdFs&iblyFng%ecast+ing+sEign*er,s&seeable(t)sEver%gaveEetGsGting&ive*n*s)ingEotGten%kDmEal)lyFt)ion)s)ted*ingEedFr)lyEingEs&ula*e*tionDthFcoming&night&unateJlyGe&y%umDward*ed*ing*s$ssil$ught%lDnd(ation-s(ed(ing(s&tainDr&teenFhBraction+s%gile&ment+sDme(s(work%nk(ly&tic%ud$eak(sDe&dFom&ingEly&s&way*s&ze)s(ingDnch%quencies+yHtIlyDsh$iction%edEndGlyGs*hipEs%ghten+ed+ing+s%nge%volous$og&sDmDnt%wn(ed(ing(s%ze(n$uit(s%strate,d,s+ing,onCy%ing#udge$el$lfil)l*ed*ing*s)sDl&er(stEy$me&sCnDction+al-ity+ed+ingIsDdEamental.istLly&ed&ingEs%eral%nier)stEy$r%niture%ryDther*moreGst$se%ion%s&y$tileDure$zzyAgainEedEingEs$lactic&xyCmeEs$ngCp%s$rageDbage&le)d)s(ingDden)sCsDoline%p$te&s&wayDher)ed)ing)sCve$y#ear&ed&ing&s$nder%eEral*isation1s,e-d-s,ing+zation1s,e-d-s,ingHlyGteIdIsHingIon-s*or,s(ic(ous&s&tic*ally*s%ius%ocide%re%tle)man*en(yDuine*ly$ographical+y%logy%metry$stureCtDsDting#hastly$ost#iant$bberish$ft&s$g$nCrl&friend&sCveEnEsDingBlad&ly%nceDss(es$ean(ed(ing(sCobal)ly%rious&y%ssy%ve(s%w&ed&ing&s$ue#nomeBo$al&s%t$d%sCesCing$ld&en&fish+es%fCneCod&bye&ies&nessEs&y$rgeous$spel%sipCtDten$vern)ed)ingGment-sGor)s$wn#rab&bed(ing&s%ce%de(s&ualHlyGte+d+s*ing+on%ffiti*o%in%mmar)ticalDnd(father(motherFsEtFedFingFsDphFic*alHs(s%sp&sDteful+ly&uitous-lyDve&itational)yDy$easyEtFerGstFly%ed(yEnDwDy$id%ef%mDndFingFs%p&s$oanDssFes(lyDundGsEp(ed(ingFsDwEingEnEsEthBuaranteeJdJingJsEd(ed(ing(sCessFedGsFing&t(s$idanceEe(d(line,s(s&ing%lt(y%nea%tar$lf%lible$mCn%s$t%s%terCy%s!haCbitFsCck&ed(r)s&ing&sCd$ilDr&cut&s&yClfDl&s%t&ed&ing&s%ve(s$m%merCnd&bookEed&ful&icapFngEleGd)rGsFingEsEyDgEedEing&overEsCppenGedGingGs&ier)stFly(nessEyCrd&back&en)ed)ing)sFrFstEly&shipEware&yDmEfulEless&ony%shCs%h%sle%ten&yCtDe&d&s%ing%red%sCveEn'tDing%oc$y$zard)s%yBeCad&acheEedFr)sEing&line+sEsDlthGy%pDrEdEingEsEt(ily(sDt&ed&ing&s%ven)s&ier)stFlyEy$el&s$ight)sCld%icopterDlEo%metDpEedEfulEing&lessEsCnce(forthCr%dDeEby&sy%itage%o&es&ic(n%ring*sDselfCs%itate$terosexual$xadecimal$yBidDdenDe&d&ous*lyEsDing$erarchical+yCghEerFst&light,ed,ing,sFy&way*s$lariousDl&sCmDself$ndsightDt&ed&ingEs$p$re&d&s%ingCs%torian,s*cIal-lyGyCt%hertoDsDting#o$bby$gCld&er)sEingEsDeEsDidayHs%low%yCme&s%osexual-ityCnest)ly)y&y%or(ary(ed(ing(s&ur)ed)ing)s$ok&ed&ing&sCpeEd&fulHly&less+lyEsDing$rde(s%izon*tal-ly%n%rendous-lyEible*y(d(fic*ed+s)y*ing&orDseFsCspital+sDt&ile&sCtDelCurEsDse(d(hold(s&ingCwDeverBuge&ly$h$mDan(e(ity(s%ble(y%or(ous&urCndredHsDg&ryDt&ed&ing&sCrry%t&ing&sCsband$t#ydrogen$phen%ocrisy*te+ical&thesis*tical$stericalAiBce$on&s#dCeaEl(istic(ly(sEsDntical,ly)fication+ed,r-s,sHy+ingGty%ological*y$iom&syncratic&t(ic(s$leBf#gnorance*tFeGdGsFingBllDegal*ly%iterate%ness%ogical%usion(trate-d-s,ing-on/sBmageFs&inaryHtion,veGe*d*s)ing$balance$matureDediateJly&nse*ly%inent%oral(tal%uneCpact&ir)ed)ing)s%end)ed)ing)s&rative(fect(ial(sonal%lausibleEement,ation1sJedJingJsEicationLs)it+lyFedGsEyFing%ortGanceItJly)ed)ing)sEseGdGsFingFsible%ractical&ess*ed+s*ingIon-s+ve&ison+ed+ing+s&obableFveHdHmentLsHsGing%ulseBnCability%ccessible(uracies,y+teDdequate&vertently%ne%ppropriate$capable&rnation%entiveDhEes%idenceHt+alKly+s%linationGeHdHsGingEudeHdHsGing(sion*ve%oherentEme(ingFpatible)etence-tGlete)rehensible&nsistencies/yLtFvenience0d0s/ing.t&rporate.d.s-ingFrect,lyDreaseIdIsHing-ly(dible,y(ment%ur(red)ing(sCdeed&fensible(inite-ly&nt&pendenceKtLly&terminateEx(ed)s(ingDicate+dIs*ingIon-s+ve*or,s(tment&rect+ion+ly&stinguishableEvidualKlyKs%uce)d)s(ing(tion&lge*d*s)ingEstrial+esHy$effective(iciency-t%quality%rtia%vitableJy%xperienced$fallible&mous&nt)ile%ect)ed)ing*on)s&licity&r(enceFior+ityDinite+ly*y%lation&exible&ictEuence,d,s+ing*tialDoErm)al+lyHtion,veGedGingGs%rastructure&equent&ingement$genious%redient-s$habit*ant-s*ed*ing*s%erent+ly(it*ance*ed*ing*s%ibit*ed*ing+on*sCitial*isation,e-d-s,ing+zation,e-d-s,ingHlyHs)te+d+s*ing+ve$ject%ure)d)s(ies)ng(y&stice$kCner%ocenceHt&vation+veCputFsFtedGing$quire*d*s)ies*ng)y$sane%ect)s(ure&nsitiveErtGedGing*onGsDide(ious&ght(nificantEstGed*nceGingGs%ofar%pect*ed*ing+on*s&iration)e*d*s)ingDtall*ation/sHedHingHsFnce+sGtHlyEead&inct(tuteIionLs&ruct+ed+ingJonLs+s)ment-al-s%ufficient&lt)ed)ing)sErance$tact&keDegerHsFral*te,d,s+ing,on)ity&llect,ualGigenceKtEndGedGingGs(se*ly)ity*ve(tGion,al.ly,s&rFact+ed+ing,on.s,ve.ly+s(courseFestIedIing.lyIsFface,d,s+ing)ere,d,nce,s+ing(im)or(mediate)ittentFnal+ly+sHtionalFpretJation1sJed-rJingJs(rogate)upt,ed,ing-on/s,s(section/sFvalIs)ene,d,s+ingItion)iew,ed,ing,s%imateDo&lerance%rinsic,allyEoduceJdJsIingItion,ory%uitive$vade)d)s(ingElid*ate(uableEriably&sionDentGedGing*on,s)orGs&rse(t)ed)ing)s&stGigate.d.s-ing.on0s)mentDisibleEtationFeGdGsFing%oke)d)s(ingElveHd*mentHsGing#on#rate$on&ic&y$rationalDelevant&spective)onsibleDitateIdIsHing+onBs$land)sCn'tColateHdHsGing*onCsueFdFsEingBtCemEsCsDelf!jack&et)s$il$m%med&ing%s$rgon$zz#ealous%ns$llies&y$rk$st$tBobDsCinEedEingEsEt(ly(sCke&d&s%ing$lly$urnal*ist-s*s(eyCyBudge(dFment,s(s&ingEment+s$iceCmp&ed&ingEs$nction%gle%iorDk$ryCst&ice(fiable-yHcationHedIsGyHing$venileAkeenDp&erEingEs$nCpt$rnel$ttleCyDboard+s%ed%ingDs&troke,s%word*s#ick&ed&ing&sCd%ded&ing%nap)ped*ing)s&ey%sCllEed(rEingEsCndEly&nessEsDg&dom&s$ss$t%chen%s#nee&sDw$ife%ghtCockFedFingFsDwEingEledgeEnEs!labDelFedFingFledGingFsDorFatoryEur%sCckEedEingEs$d%derDiesDy$g%er$idDn$ke$mpCndEedEing&lordEs(cape%eDguageIsCrgeFlyFrFst%k$ser(sDt&ed&ingEsCte&lyErEstDter$ugh(ed(ing(s(ter%nch)ed*s)ing$vatoryCw%nDs%yer)sCy%er(s%ingDout%s$zinessDyBeachDdEedFr)s*hipEingEsDf&let*s%gue%k%n&ed&ing&s%pDrnFedFingFsFtDst%therDveFdFsEingCcture*d*r+sHs)ingCdCftCgDalFly%end)ary%ible&slation&timate-lyDs$isure$monCnd&ing&sDgth)s)y%ient%s&es%t$sbianDsEerEonGs%tCt%halDsDterGsEingCvelFs#iabilityEle%ison$bel&ral(ties)y%rarianHesGy$cence*s(se*d*s)ing$dCeDdDsCfe&styleEtimeDt&ed&ing&sCght(ed)r)st(ing(ly(ning,ed,sFsCkeEd&lihoodFyEsEwiseDing$mb&sDit(ation-sFedFingFsCneEar&dEs%guistic%ingDk&ageEedEingEs$on$p%s$quid&or$spDtEedFn)ed*r)ing)sEing*sEs$t%er(alHly)ry)teHure%re%terEleCveEd&ly&rEs(tDingBoadEed(rEingEsDn&s$bbyCcal(ly(s&te)d)s(ingGonIsDkEedEingEs$dgeCgDgedEingDicFal*ly%oDs$nelyDgEerFstCokEedEingEsDp&hole&sDse(ly$rd&sDriesEyCseEsDingDs&esDtCtDs$ud&er(stEly%syCve&d&ly&r(s&s%ingCwDer(ed(ing(sEst$yalBuck&ilyEy$dicrous,ly$ggage$mp&s$naticDch(time%g&s$rk&ed&ing&s$st$xuryBying$ric(sAmachine*ryHsCdDe%ness$gazine+sDic(alDnetic&ificentFtudeCil&box&ed&ing&sDn&frame,sEly&s(treamEtainIedIingIs(enance%zeCjorFityCke&r(sEsDing$le&s%function%iciousCnDageGd)mentGr*sGsFing%date)ory%gle)d)s(ing%ia&festation+ly+o&pulate-d-s,ingKon%kind%nedFr&ing%power%sDual)lyGs&facture.d.r/s.s-ingDyCp%ped&ing%sCrch%gin)al+ly)s%italDkEed(r)sFt)ed)ing)sEingEsDriage(ed)sEy(ing%vellous)ous$skDs&esEive*lyDter)sCtch(edGs(ing%eErialIsDhematical/ly-ian0sKs%rices(xDterGs%ure$ximise)zeFumCyDbe%or$zeBe$al&sDnEingHfulHlessHsEsEt(ime&whileDsureHd*ment.sHsGing%tCchanic+alIsHsm,sCdiaEcal(ine&evalEumGsCetEingHsEs$gabyte+s$lody%tCmberGsHhip%orable(iesFyCn%d&ed&ing&s%tal)ity)lyEionHedHingHs%u&s$rcury&yDeEly%ge(d(s&ingDitFs%ryCssEageHs&ed(s&ingEyCtDal&phor%er(sDhodGs%re(s&ic&o(s#ice%rocomputer0s(processor(wave$ddayEleDnightCght(y%rate*d*s)ing*on$ld&lyDe&ageEsDitary%k%lEionHs$micCndEedEing&lessEsDe&d&sDimal*ist(ise)zeFum&ng&ster+sDor(itiesHy%t%usEteGs$racle*s(ulous%ror)s$scellaneous%direct,ed,ing,s%erable+y(y%fortune%guide+d+s*ing%interpret/ed/ing/sDleadHingHsFd%place+d+s*ing&rint%read*ing*s(present/ed/ing/sDsEedFs&ile*sFng(on%tEakeHn+lyHsGingEook&sDunderstandNingNsKoodEseCxDedEsDing%ture#nemonic#oan&ed&ing&s$b%ile$ckCdDeEl(ed(ing+s(led)ing,sFs&rate+ly*ionFn&s(t%ification/sGedHsFyGing%ule)s$ld%e&cular*e+s$mDent)arily)s)um$narchDeyDitor*ed*ing*s%key)s%ochrome&poly%ster*sDth(lyFs$od%n&sCral(ity(ly(sDe&overDningHs%on(s%tal)ity)sCstElyCther)sDion)s&vate+d+s*ing+on(e)s%or(s(way+s%to$uld%nt(ain+s(ed(ing(s%seDthCveEdEmentIsEsDie(sEngBuch%k&ed&ing&s$d%dle)d)s(ing$g%sCltiple+s*ication+ed,s*y+ing$m%ble%my$ndane$rder)ed*r)ing)s$scle)s%eum)sDic(al(ian+sDt$tter)ed)ing)s%ual)lyByCself%teriesHous-ly)y&ic$th&ical&ology&s!nail&ed&ing&sDve$kedCmeEd&lessFyEsDing$rrative&ow)er*st$stier)stEyCtionGal+ly)s&ve)sDuralHlyFeCughty$yBearEbyEerFstEly%t&lyCcessarilyIyGityDkCedEedEing&le)s*s+lyEs$gateFive%lect*ed*ing*s&igible%otiable*te,d,s+ing,on.s$ighbor+hood+s*ur,hood,sDther$rve(sEous$st&ed&ing&sCt%sDwork*ed*ingHs$ural%tralCverFthelessCw%comer+s%er&st%lyDs&letter-s&paper,sCxtBice&lyErEst%k&ed&ing&name+s&sCght(mare(s$lCneBo$bleDody$de&sCise(sEy$minal*ly)te+d+s*ingCne&thelessDsense$onCr%mEal)ityGlyDth(ern$se&s%talgiaCt%able)y&tionDeEdEsDhingDice)able,yGdGsFing&fication)ed*sFy)ingEng&on)s%orious%withstanding$un&sCvel(s(ty%ice)sCwDadaysDhere#uclear$isance$llCmbEer)ed)ingGsFst%eral*s(icHalFous$n%s$rse(s$t%s!oarBbey&ed&ing&sCjectGedGingHon,ableJs*veGs$ligation*ory(e)d)s(ing$noxious$sceneEure*d*s)ing*tyDervation.sGeHd*r+sHsGing&ss)ed*s)ing*on%olete%truct+ed+ing+sCtain)ableGedGingGsCviousHlyBccasionIalKlyIs%upationFiedHsFyGingErFred*nce-sGingFs$eanBdd%lyDsBfCf%ence*s(d)ed*r+s)ing)s(se*s)iveErFedFing+sFs%handDiceGr*sGsFial+ly+s%set)s)ting&pringCtenBhBilBldDerEst#mission+sDtEsEtedFingBnCceCeDs&elf$going$ionClyCto$us$wardsBpenEedEing&lyEs%ra(sFteHdHsGingHon,alJsGorIsCinionHs$ponent+sErtunitiesKyEseGdGsFingGteHion%ress*ed+s*ing+on$t%ed%ic(al&mal(isation*e+d+s*ing*tic)zation*e+d+s*ing(um&ngEonGal+lyGs%s$us&esBr$al%nge$bit(al$chestra,lCderFedFingFsDinary$gan(icGsation/sHeId+r,sIsHingGzation/sHeId+r,sIsHing(s$ient)al*te,d,s+ing,on)ed)ing)sDginGalIly+s*te,d,s+ing+or)s$thodoxBtherFsFwiseBughtCrDsEelvesCt%come*s&ry%datedDer%going%line*d*s)ing&ookDput)s%rage*d*ous*s)ing&ight%setEide&tanding%weigh+sBverEall&came(ome+s*ing&draft(ue&flow&head+s&lap(oad+ed+ing+s)ng)ok+ed+ing+s(y&night&price,d,s+ing&ridden*e+s*ing(ode&seas&time(one+s&view&whelm,ed,ing,s(riting+tenBweDdDsCingCn%edErFs)hip%ing%s#xygen#zone!pace%ifierDkEage*dHs)ing&edFt)s&ing&s$d%ded&ing%sCge&dEs%ingCidDnEful*ly&less&s&t(ed(ing+s(sDrEs$lace%e$n%el(s%ic%t&sCper(backFs$r%ade(ise(oxEgraph,sEllel+s&meter,s&noia*d&phrase%donDent)heses,is)s%ityDk&ed&ing&s%liament%ochial&dy%rot%se(d(s&ingDtEialHly(cipant.s,te.d.s-ing)le+sGularKlyFes(tion,ed,ing,sEly&ner*sEsEyCss&age*sEed(nger,sFsEing(on*ate(ve&port&word+sDt&e$tDch(ed)s(ing%entDh&etic&s%ienceGt*s%ronise,d,s+ing*ze,d,s+ingDternHsCuse(d(s&ing$vementCyDedDing%ment*sDsBeace(fulDk&s%nut)s%sant*sCculiar$dal&nt)ic)ry)s%estrian-s$er&sCn%alties)y%ce&il%ded&ing&s%guin%nies&y%sCople)sCr%ceive+d+s*ing(nt*age*s(ptionDfect*ionHlyEormHance.sHedHingHsDhapsDiod)ic+ally)s&pheral-sDmanentJly&issibleIonFtGsGtedHing%petual%secute,d,s+ing&ist*entEonGal+ities-yIly)nelGs&pectiveEuadeIdIsHing)sion%verse$tDrol%ty#harmacies*yDse(d(s&ing$enomenaIon-s$ilosopher.s,ical-esJy$oenixDne(d(s&ing%to(copy(graph-ic-s(sCrase)dGs(ing$ysicGal+ly)ist,s)s(ologyBi$anoCckEedEingEsDtureHs$eDceFs$g%eon%sCle&s%l&s%ot$n%ch(ed)s(ing%k%sDt&sCpe&line&s$t%ch%fall*s%y$zza(sBlaceFdFsEing%gue)d)s(ingDin(lyDnEe(sFt)ary)sEnedFingEsEt(ed(ing(s%ster*ed*ing*sFic%te(s&form%usibleDyEed(r)s&groundEingEsCeaEsant+lyFeGdGsFing(ureDntyCotEs&ted)r(ing%yCug&ged(ing&s%ralDsBocket)sCem&sDt&ic&ry&sCintFed)r*sFingFlessFs%son)ed)ing)s$ke$lar%eDice)manFiesFy&sh)ed*s)ing&te)nessFical,ly*ian-s*sDl&s&ution%ynomial$mpousColDr&er(st&lyCp%e%ped&ing%s%ulaceGr*ity)te+d+s*ingIon-s$rk%nographyDt&ability)le&ed(r)s&ing(on*s&ray*ed*ing*s&s$se&d&s%ingEtion+ed+ingIsGve+ly%sess*ed+s*ing+onEibilitiesKyGleHyDt&age(l&cardEed(r)sEingEmaster&pone+d+s*ingEs(cript&ulate$t%ato)esDentialJlyCundFs%r&ed&ing&s$verty$wderDer(edFful(ingFs#racticableIlJly,sHe+d+s*ingGse+d+s*ing%gmatic%ise%y&ed(r)s&ing&s$each)ed*s)ing%caution-s&ede*d*nce+t*s)ing&iousFseHly)ion%decessor.s&ict*able*ed*ing+on-s*s&ominantly%faceEerGableJyGence-sGredHingGs&ix)ed*s)ing%gnancy*t%judice,d,s+ing%liminary%mature,ly&ise*s(umDparationGeHdHsGing%requisite%scribe,d,s+ing*ptionEenceGt*ationHedHing*lyHsFrve+d+s*ingEidentEsFedGsFingFure+sEumablyGe*d*s)ing%tend*ed*ing*s)tiousEty%vail(lentEentHedHing+onHs&iew*erFousIlyCice(dFs&ing%de%est)s%marilyGyEe(sEitive,s%nce(ipal,lyHleJsEtFedGrHsFingFout+sFsDor(ities*y%se(s&on)er+s%vacyFte*ly)isation*zation&ilege,d,s+ing%ze(s$o%babilities-y)leHyElemHsDcedure,s(ed*ed*ing-s*sFssHedIsHingHorJs&laimDduceHd*r+sHsGingGtHion+ve,ityHs%fessionKal/s*or&ile*s(t)able)s&oundDgram*mableIeJdJrKsJsIingHsFess+ed,s+ing%hibit+ed+ing+sDject*ed*ing+onHs%liferation&ong*ed*ing*s%minentFseHdHsGing&ote*d*s)ing*onEpt)ed)ingGly)sDne&oun*ce,d,s+ing&unciationDof(s%pagandaEerGlyGtiesHy&hetEortion-al-sFsal+sGeHdHsGing*tion&rietary%se(cute,d,s+ing,onEpect+ive+s&titute-sDtectHedHingIonHs(inFst&ocol+s(type%udDveFd(nFsEideHdHsGingFng(sion,al,s&ocative(ke*d*s)ing%ximity#seudo$ychological-st/s,y#ubDlicGation.s)ise,d,s+ingHty*ze,d,s+ingGlyFshHed+r,sIsHing$ddingCllEedEingEs%p%se(s$mp&ed&ing&s$n%ch(ed)s(ingEtuationGre%ish)ed*s)ing)ment%s%t&s$pil(sCrchase+d+s*ingDeEly%ge%ity%pleEoseHs%sue)d)s(ing)tCshEedFsEingCtDsDtEedEingEs$zzle)d)s(ing#ython!qualification0sHed+r,sIsGyHing(tiesGyDntitiesHy(umDrter*s$een(s%ries&y%stFion+able+ed+ing+naireIsDue(d(s&ing$ibbleDckFerGstFlyDet(er)stFlyDtEeEsEting%z$ota(s(tion,sEeFdFsEing!rabbit)s%idCce&d&s%ial&ng&sm(t%k&et&s$dar%iation&cal*lyEo(s&us$g%e$id&s%l&road&s&wayDn&bow&ed&ing&sDseFdFsEing$m%pantCnDdomGly%gEe(d(s&ing%k&s%t&ed&ing&s$peDidFlyCreEly&r&st$sh$tDe&dEsDher%ing&o(nal+e+ly(s%s%tle)d)s(ing$ve&d&s%ingCw$y$zorBeCachFedGsFingEt(ed(ingGon+ary+s(or(sDdEableEerGs*hipEilyFng*sEsEyDl&isationGeHdHsGing)ticFty(zationGeHdHsGingEly&m(s%r&range,d,s+ingDsonGableJy)ed)ingGs&sure+d+s*ing$build*ing*s)tCcall)ed)ing)s%eiptFveHd*rHsGingEntGlyEption%ipe)s(ient,s%kless&on)ed)ing)s%laim%ognisableIeJdJsIingHtion*zableIeJdJsIing&llectionEmmendJation1sJedJingJs&ncile(siderErdGed*rGing,sGsEverHedHingHs*y%reational&uit*ed*ing*ment*s%tangle*ular&ified+s)y*ing%ursion*ve%ycle*d*s)ingCd%efine+d+s*ing%irectDuceGdGsFingFtion,s&ndancyItCferFence,dJs+ing*dumFredGingFs%ine)d)s(ingDlectHedHingIonHs(x%orm)at)ed)ing)s%rain&esh*ed+s*ing%und&salFeGdGsFing&te$gainErdGedGingGlessGs%imeEon)al)sEsterIedIingIs)rationDret)s)tably*ed*ingDularHlyGtionKs$ign%nstate,d,s+ing%terateCjectGedGing*onGsClateGdGsFingGon+sJhip/sGveIly+s*ity&x(ed)s(ing&yDeaseHdHsGingEvanceHt%iabilityGle*y&ed(f(s(ve*d*s)ingEgion+sHus%ocation%uctanceIt,lyDy&ingCmain)derGedGingGsErk)able,y)ed)ingGs%edyEmberIedIingIsDindGed*rGingGs(iscentDoteGlyEvalFeGdGsFing$name)d)s(ing%d&er)ed)ing)s&ing(tion&s%ew(ed(ing(s%tCpair)ed)ing)sDeat)ableGedIlyGingGs&nt&rtoire&tition+ve%hraseDlaceHdHment.sHsGingEiedGsEyFingDortGed*rGingGsDresentJation1sMve1sJedJingJsEoduce,d,s+ing+tion%ulsive&tationCquestHedHingHsEireHdHmentLsHsGing(site$read)ing)s$scueDearch+er-s&mblance*e+d+s*ing&nt&rvation.sGeHdHsGing&t(s(ting%ide)nceHt+s)s&gn)ation)ed)ing)s&st)anceDolution(ve*d*s)ingErt)ed)ing)sEurceIsDpect*able*ed*ing+veKlyHsEond*ed*ing*sGseIs*ibilitiesNyJleDtEart*ed*ing*s(urant-s&ed&ingEoreHdHsGing&rain+ed+ing+sFictIedIing,on.s,veIs&sDultGedGingGs&me)d)s(ing&rrection$tailFn)ed)ing)s%ire)d)ment)s(ing%ract&ieval*e+d+s*ingDurnGedGingGs$useCvealGedGingGs&lation&nge(ueErse*d*s)ing(tDiew)ed)ing)s&se)d)s(ing)on%olt)ed)ing)s(ution-ary$ward)sDrite*s)ing)ten&ote#hetorical$yme%thm#ibbon$ce%h&er(stCd%denEingDe&sDiculous-ly&ngDsCght(lyFs%id%orousCng&ed&ing&s$ot$p%ped&ing%sCse&n&s%ingDk&ed&ing&s&y$tual)s$val(sDer(sBoad&s$bot(s%ust$ck&et&s$d%eCle&sDl&ed&ing&s$man(ce(tic$ofDmEsDt&s$pe$se$t%ate)d)s(ing)on%tenCughFlyDnd(about(ed(ing(s%tEe(d(sEine*ly*s)g&sCw%s$yal(ties#ubDberEish$de$in&ed&ing&sCle&d&r(sEs%ingCmor(ed(ing(sEur)ed)ing)sCn%gDningDs$ralCsh&ed(s&ing%ty!sabotage$ck&ed&ing&s%red&ifice,d,s+ingCd%den)ed)ing)sDlyCfe&guard,sElyErEstEty$gaCid%l&ed&ing&sDntCkeDi$laries(yDeEs(man%t%vationCmeDple)d)s(ing$nd&wich+es%e%g%ity%k$rcasm)ticCt%ellite,s%ire&sfaction,orily.yGiedIsGyHing$uceCveEdEsDing)sCwCyDingDsBcale(d(s&ingDn&dal&ned)r(ing&s%rce)ly&e(d(s&f&ing&let%tter*ed*ing*s$enario+sEe(ry(s%ptical$hedule+d+r+s*ingEme)s%olar*sEolGsCienceHsFtific-ally*st,s$opeDre(dFs&ing%tchCrap(ped)ing(sEtch*ed+s*ing%eam)ed)ing)sEenGs&w(ed(ing(sDipt)s%oll)ed)ing)s$um#ea%l&ed&ing&sDrchGedHsGingDson%t&sCcondGary)ed)ingGlyGsDret)ariesIy)ly)s%tEionHs&or&s%ularEreFityCe%dDingDkEingEsDmEedEing*lyEsDnDs$gment*s$ldomDectGedGingHon*ve,lyGsDf&ishDlEingEs$mantic+sDinar*sCnd&erEingEsDior%sationEe(sEibleHyFtive+ityDtEence+dIs*ing&ient(ment,al,sCparate+dIly+s*ing+on*or,s$quelFnceIs)tialCrialEesEousHly*ness%mon%vant*sEeFdFr)sFsEiceHsFngCssionHsCtDsDting*sEleGdGsFingCven(thEralFeGly(ityCx%es%ist%ual)ity)ly%y#hade(s&ow%ke(n(s&ing&yDll(owDmeDpe(d(s&ingDreFd(holder.sFsEingEp(lyCe%d&ding&s%ep&rEt(sDlfEl(s&ter&ve)sCift(ed(ing(s%ne(d(s&ing&yDp&ped(ing&s%rt$ock(ed(ing(s%e&s%ne%okEt(ing(sDpEpedFingEsDrtFage(en*ed*ing*sGrGst(handFly(s%t&sDuld)er+s&t(ed(ing(s%veDwEed(r)sEingEnEsCut&downEsEting$y#ic%k&en)ed)ing)sCde&dEs&ways%ing$ghEt(ed(ing(s%maDnEal)ed)ing)led*ingGs(ture,sEedEificanceKtLlyFngEs$lence(t%icon%lier)stEy%verCmilar*ities,yHlyDpleGrGst(icity)fied,s*y+ing)sticFy%ulate+d+s*ing+onFtaneousMly$nDce(reHly%e%ful%g&er)s&ingEle)s&s&ular+ly%ister%k&ing&s%s$r$sterCtDeEsDsDting%uate*d*s)ingHonJsCx%teen&h&ies&yCze&dEs%ing#keleton%ptical%tch)esCill(edFs%n%p&ped(ing&s%rt$ull$y#lag%ng%sh%ve(sCeep(ing(s%pt$ice(d(s&ing%d&e(s&ingDght)er*stGly%mDp&ped)ry(ing&s$ogan%pe&py%t&sDw&edFrFst&ingEly&sBmallFerGst(ish%rt%sh(ed)s(ing$ell(s(yCile(d(s&ing%th$oke(d(r)s(s&ingDoth)ly$ug#nack%g%il$eak(ed(ing(s(y$iff$obbery%wBo$ap$berCcial)ism+t)ly&etiesGy%k&et)s&s$dCftEware$il$larDd&ier*s%eEly&s%icitor,sEd%oDutionIsDveFdFsEingCmeEbodyEhowEoneEplaceEthingFimeIsEwhatGereCn%g&s%sConEerFstCphisticateMdMsLing$rdid%eDryDtEedEingEsCught%l&sDndFedFingFs(track%pDrceGsDthFernBpace(dFs&ing%nDre(s%tialCeakFerHsFingFsDcial*ise-d-s,ing,t+ty+ze-d-s,ingHly*ty(esFficIally,tion0sHedIsGyHing(men&tacular(rum&ulate+ion%dDech)esEd(ing(sDllFedFing+sFsEtDndFingFsEt$here$ies%got%ke%ll%n%ralEit)s)ual%tEe&s&ted(ing$lendidDitFsFting$oil(ed(ing(s(tDkeFn(sman%nsor*ed*ing*s&taneous.ly%of&l%rt(sDtEsEtedFing%ut$rang&yDeadGingGsDing)ing)s%ung$ur&ious$y#quadEre)d)s(ing&sh)ed*s)ing%eeze*d*s)ing#tabilityEle%ck(sDffDgeFs&ger*ed*ing*s%ir(case(s%ke%le&l%mp(ed(ing(s%nceEdFard+ise.d.s-ing,ze.d.s-ingIsFing(pointFs%r&e(d(s&ing&k&red(ing&sEtFed)r*sFing(le*d*s)ingFs&ve)d)s(ingDteFdFmentJsFs&icFngFon*aryHsFsticJalJsEusDyEedEingEs$eadily(yEl(ing(s&m%el&p&r(ed(ing(s%m&sDp&ped(ing&s%reo)type-s&ile&lingCickFingFs(y%ffDll%mulate,d,s+ing,on%r&red(ing&sCock(s%le(n%machDneFsDodDpEpedFingEsDrageEeFdFsFy)s&iesFng&m(sEyCraightIforward(n)sEnge*ly*r*st&tegic+esHy&w&yDeam)sEet)sEngth+en&ss)ed*s)ing&tch*ed+s*ingDictGlyEkeGsFingEng)entGs&p(ped)ing(s&ve%okeEng)er*stGlyDuck(turalIe,dJs+ing&ggle+d+s*ingCuckDdentHsEiedGs(oEyFingDff(ed(ing(s%mble*d*s)ing%n&ned(ing&s&tDpid)ityCyle(sBubject*ed*ing+veHs%missionFtGsGtedHing%routine-s%scribe*ptionEequent-lyFt&idiary*se,d,s+ing*ze,d,s+ing&tance,sHtial.lyFitute-d-s,ing-onDtle)ties*y(y%way)sCcceed*ed*ing*sFssHfulKly*ion+ve*orDhCddenGly$e%d%sCfferGed*r+sGingGsEiceGientKly(xCgarDgestHedHingIonKsHs$icidal)e%ngDt&abilityGleHy&eFdEingEsCm%maries*se,d,s+ing*ze,d,s+ingGy&edFr&ing%sCn%dry%g%k%light%ny%rise%shine$per(b(ficial.ly)luousFior+ity(market(natural(vise,d,s+ing,on.sIor-s%plement-aryFied*r+sHsFyGingEortHed+r,sHingHsFseHdIlyHsGing&ress+ed,s+ing,on%remeCreElyDface*s%gery%name%plusEriseIdIsHing-ly%round+ed+ing.s+sDvey)s&ivalGeHdHsGing$sceptibleDpectHedHingHsFndHedHingHs)sionEicion+us-ly%tain*ed*ing*s#wallow*ed*ing*s%m&p(ed(ing(s%p&ped(ing&s$ear(ing(s&t(ing(s%ep(ing(s&t%pt$im&ming&s%ngDtchGedHsGing$ord&e&n$umBymbol)icGs%metric*y%pathetic*ies+se+ze*y&honies*y&tom*s$ndicate&rome%onym*ous*s%tactic,allyFx&hesis+zerCstem)aticGs!tabDleFs%s$ck&ed&ing&le)d)s(ing&s%tic)al)s&less$g$il&or)ed)ing)s&sCkeEn&r(sEsDing$le&nt)ed)s&sDkEedEingEs%l$me$ngentDkEs$pDeEsCrget)sCskEsDte(d(less(s&ingCughtCx%ation%es%i%payer+sBeaDchFer*sGsFingDm&s%pot%r&ed&ing&sCchnical,lyGqueJs(ologicalJyCdious$enage*r+sDthClephone,s&scopeEvisionDlEingEs$mperGature.s&leEorarilyIy&t(ation(ed(ing(sCnDd&ed(nciesHy(r&ingEs%nis%s&e&ion%tative,ly&hCrm&edEinal+lyIs*te,d,s+ing,on+or)gGologyEs%ribleHy(fied+s)y*ing(tory&or)ism+t,s%seCstEedEingEsCxt&book+s&s&ualBhanEk(ed(ful+ly(ingFsDtCe%ater(re%e%ftDir(sDm&e(sEselvesDn%ological*y&rem*sGtical.ly(iesFy%rapyEe(abouts)fterFbyFfore(in(ofDse(s&isDyE're$ick(ness%ef&ve)sDnEgFsEkFingFsDrd&st&tyDs$orough+fare/sIlyDse%uEghGtHs&sFandIs$readFt)en+ed+ing+s)sEe&sholdEw%oat)sEughHout*putEwFingFnFs%ust)ing)s$umbDs$y#ickEetGs$died(s%y&ingCeDdDs$gerDht(ly$le&sDlCmeEd&rEs(cale&tableDingCn%s%y$p%s$re&d&s(ome%ingCtleFsBo$ad%st$baccoCday$e%sCgether%gle$ilet)sCken(sCld%erance*t)te+d+s*ing%l$mato)es%eDorrow$n%e&s%gueDight%sCoDk%l&sDthCpDic(alFs%s$re%n%ture$ssCtalFlyCuchFedGsFing%gh%r&ist*sCwardGs%er(sDn&s$y%sBrace(d(s&ingEk(ed(ingFs%de(d(s&ing(tionJal.ly,sDffic%gedy&ic%il(ed(ing(sEnFedFingFs%nsaction.s(criptFferIredJingIs)orm,ation,ed,ing,s(ient)t*ionFlateJdJsIingJon.s+or(mission/s*t+s+ted-r.s,ing(parentGort,ed,ing,sDpEpedFingEsDsh(canDvel)ed)ing,s)led*ing-s)s%y$ead&sureEtFedFingFmentFs(yDeEs%k%mendous-ly%nd(s(yCial(s&ngle+s%be(sDck(s(yDedEs%fle%gger*ed*ing*s%logy%nityDp&le&os&s%umph%viaGl*ly$olley%op(sDuble*s&ser*sCuckFsDeDly%mpet%ncate+d+s*ingEk(sDstFedFingFs(yDth(sCyDing#ube&sCne&d&s%ing%nel)sCrnEedEingEs&table$tor(ialBwelve%ntiethFyCice%n&s%st(ed(ing(sCoByingCpeEdEs(et*s*ting&writerDical*lyEng$re&s!ughClyBltimateIly#mbrellaBnableDcceptable%ffected%mbiguous%ttended%uthorised,zed%vailable&oidableDware$balanced%earable&lievable.y%iasedCcertain,ty%hanged%leFar%omfortable(mon&nnected(scious(vincing$definedEr(estimate(go*es*ing*neGraduateNs*ound.s(lain*y)ie+s*ne,d,s+ing)yingFneathFstand-ableKingKsHood(take,n,s+ing)ook(went&sirable%id%o&cumented&es&ing&ne&ubtedly%uly$easy%mployed+ment%xpected-ly(lained$fair&miliar%inishedDortunateLly&unded%riendlyChappy%ealthy&lpful$ified)sEorm*ly&y(ing%mportant%nteresting%on(sDque)lyDtEe(d(s&ingEs&yDversal,ly*eHitiesJy$justifiedCknownClessDikeGlyEmited%oad&ck)ed)ing)s%ucky$naturalDecessarilyKy$obtainable%fficialCpleasant%opular%redictable$read)able(listicFsonable&lated(iable$safe&tisfactory%een&t%olicited&und%pecified%table%uccessfulEitable&pported&re&specting$tidyEl%o%rue$usable&edEual*lyCwanted%elcome%illing&se%orkableBp$bringingCdateGdGsFing$grade*d*s)ingConCper$right$sDetFsFting%ide%tairs$wardGs#rban$ge&d&ncy(t)ly&s%ingBs$ableDgeCeDdDful)ly)nessDlessDrEsDsCingCualFly#tilitiesGy$terFly!vacancies)yEtionIs%uumCgueFly$inClidFity%leyDuableEe(dFs&ing%ve(sCn%dalism%ish)ed*s)ingDsCriableIs(nce)t*sFtion,sEedFs(tiesGyEousDyEingCstEly$tBector)s$getable,s)rian$hicle*s$in$locity$nd&ed&ing&or&s%ture%ue(s$rb&al)ly(tim&ose&s%dict%ification)ed*s(y)ing%satile&e(sEionHs&us%tical+lyDy$ssel$tBia%ble$carDe%inity&ous%tim)s&oryCdeoCew&ed(r&ing&point,sEs$gorously$le%lage*s$ntage%yl$olate)ion&ence)t*ly&in$rgin%tualHlyFe)s%us(esCsibleEonEt(ed(ing(or*s(s%ual)lyCtal#ocabulary&lCice(s%d$ltageDume)s&ntarily+y)eer,ed,ing,s$mitCte&d&r(sEs%ing$uch$wel#ulnerable!wade&d&s%ing$ffle$ge&sCitEedEingEs$ke&d&s%ingClkEedEingEsDl&etEs$nder)ed)ing)sDtEedEingEsCr%d%ehouseDm&ed&ing&sDnEedEing*sEs%p&ed&ing&s%rant*y%s%time%yCsDh&ed(s&ingDn'tDteFd(fulFsEingCtchFedGsFingDer(s$ve&d&s%ingCyDsBe$ak&ness+es%lth)yDpon)sDrEingEs&y%sel)sDther$d%ded&ing%s$eDk&dayEend*s&lyEs$ighFtDrdClcomeHdHsGing%fareDlCntCreCstEern$t%s%ting#hale(sDtEeverEsoeverCeelFsDn&ceEeverDreFasFby(uponFverDtherCich(everDleEst%m%skey(y&tle*sDte(sCoDeverDle(heartedly&lyDm%op(sDseCy#ickedCdeElyErEspreadFt%thCfeCld&lyDlEedEing*lyEsCnDd&ed&ingEow)ingGs&sDe&s%g&s%ner)sEingDsDter$pe&d&s%ingCre&d&s%ing$sdomDe&r&stDhEedFsEing$t%chDhEdraw+al+ing+n+s)ewEinEout%ness*ed+s*ing%ty$ve&s$zard#oke&n$lfCman%batDenCnD'tDderGedGful,lyGingGs&rous%t$odEen&sCrdEedEingEsDeDk&ableEedFrGsEing*s&loadEs(hop(tation.sDld(s(wide%m&sDnDriedGsEyFingDse&hipEtDth(lessFwhileFyCuldFn't%nd$w#rap&ped)r*s(ing&s%th$eck(ed)r(ing(s%n%tched$istDteFr)sFsEing*sEtenCong(ly(sDte!yard&s$wnBear&lyEsCllowCsDterdayCt%i#ield(sBouD'reDng(er)stDrEsFelf*ves%thAzero&s#one&s$om";

export function ocrCore() {
	'use strict';
	const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
	function detInput(rgba, w, h, limit) {
		const scale = Math.min(1, limit / Math.sqrt(w * h), 4 * limit / Math.max(w, h));
		const tw = Math.max(32, Math.round(w * scale / 32) * 32), th = Math.max(32, Math.round(h * scale / 32) * 32);
		const data = new Float32Array(3 * tw * th), sx = w / tw, sy = h / th;
		if (sx > 1 || sy > 1) {
			for (let y = 0; y < th; y++) {
				const ya = y * sy, yb = Math.min(h, ya + sy), y0 = ya | 0, y1 = Math.min(h - 1, Math.max(y0, Math.ceil(yb) - 1));
				for (let x = 0; x < tw; x++) {
					const xa = x * sx, xb = Math.min(w, xa + sx), x0 = xa | 0, x1 = Math.min(w - 1, Math.max(x0, Math.ceil(xb) - 1));
					let r = 0, g = 0, b = 0, area = 0;
					for (let yy = y0; yy <= y1; yy++) {
						const wy = Math.min(yb, yy + 1) - Math.max(ya, yy), row = yy * w;
						for (let xx = x0; xx <= x1; xx++) {
							const wxy = wy * (Math.min(xb, xx + 1) - Math.max(xa, xx)), idx = (row + xx) * 4;
							r += rgba[idx] * wxy; g += rgba[idx + 1] * wxy; b += rgba[idx + 2] * wxy; area += wxy;
						}
					}
					const inv = area > 0 ? 1 / (255 * area) : 0, o = (y * tw + x) * 3;
					data[o] = (b * inv - MEAN[0]) / STD[0];
					data[o + 1] = (g * inv - MEAN[1]) / STD[1];
					data[o + 2] = (r * inv - MEAN[2]) / STD[2];
				}
			}
			return {data, tw, th, sx, sy};
		}
		for (let y = 0; y < th; y++) {
			const fy = h <= 1 ? 0 : Math.min(h - 1, Math.max(0, (y + .5) * sy - .5)), y0 = Math.min(h - 1, fy | 0), y1 = Math.min(h - 1, y0 + 1), dy = fy - y0;
			for (let x = 0; x < tw; x++) {
				const fx = w <= 1 ? 0 : Math.min(w - 1, Math.max(0, (x + .5) * sx - .5)), x0 = Math.min(w - 1, fx | 0), x1 = Math.min(w - 1, x0 + 1), dx = fx - x0;
				const i00 = (y0 * w + x0) * 4, i01 = (y0 * w + x1) * 4, i10 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4, o = (y * tw + x) * 3;
				for (let c = 0; c < 3; c++) {
					const v = (rgba[i00 + c] * (1 - dx) + rgba[i01 + c] * dx) * (1 - dy) + (rgba[i10 + c] * (1 - dx) + rgba[i11 + c] * dx) * dy;
					const k = 2 - c;
					data[o + k] = (v / 255 - MEAN[k]) / STD[k];
				}
			}
		}
		return {data, tw, th, sx, sy};
	}
	function hull(points) {
		points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
		const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
		const lower = [], upper = [];
		for (const p of points) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
		for (let i = points.length - 1; i >= 0; i--) { const p = points[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
		upper.pop(); lower.pop();
		return lower.concat(upper);
	}
	function minRect(h) {
		let best = null;
		for (let i = 0; i < h.length; i++) {
			const a = h[i], b = h[(i + 1) % h.length];
			let ux = b[0] - a[0], uy = b[1] - a[1]; const len = Math.hypot(ux, uy); if (!len) continue;
			ux /= len; uy /= len;
			let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
			for (const p of h) { const u = p[0] * ux + p[1] * uy, v = -p[0] * uy + p[1] * ux; if (u < minU) minU = u; if (u > maxU) maxU = u; if (v < minV) minV = v; if (v > maxV) maxV = v; }
			const area = (maxU - minU) * (maxV - minV);
			if (!best || area < best.area) best = {area, ux, uy, minU, maxU, minV, maxV};
		}
		if (!best) return {cx: h[0][0], cy: h[0][1], ux: 1, uy: 0, w: 0, hgt: 0};
		const cu = (best.minU + best.maxU) / 2, cv = (best.minV + best.maxV) / 2;
		let r = {cx: cu * best.ux - cv * best.uy, cy: cu * best.uy + cv * best.ux, ux: best.ux, uy: best.uy, w: best.maxU - best.minU, hgt: best.maxV - best.minV};
		if (Math.abs(r.ux) < Math.abs(r.uy)) r = {...r, ux: -r.uy, uy: r.ux, w: r.hgt, hgt: r.w};
		if (r.ux < 0) r = {...r, ux: -r.ux, uy: -r.uy};
		return r;
	}
	function corners(r) {
		const hw = r.w / 2, hh = r.hgt / 2, vx = -r.uy, vy = r.ux;
		return [[r.cx - r.ux * hw - vx * hh, r.cy - r.uy * hw - vy * hh], [r.cx + r.ux * hw - vx * hh, r.cy + r.uy * hw - vy * hh],
			[r.cx + r.ux * hw + vx * hh, r.cy + r.uy * hw + vy * hh], [r.cx - r.ux * hw + vx * hh, r.cy - r.uy * hw + vy * hh]];
	}
	function detBoxes(prob, tw, th, sx, sy, {thresh = .3, boxThresh = .6, unclip = 1.5, minSide = 3, max = 1000} = {}) {
		const n = tw * th, label = new Int32Array(n), stack = new Int32Array(n), boxes = [];
		let next = 0;
		for (let s = 0; s < n && boxes.length < max; s++) {
			if (label[s] || prob[s] <= thresh) continue;
			next++; let top = 0; stack[top++] = s; label[s] = next;
			const edge = []; let sum = 0, count = 0;
			while (top) {
				const i = stack[--top], x = i % tw, y = (i / tw) | 0; sum += prob[i]; count++;
				let boundary = false;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= tw || ny >= th) { boundary = true; continue; }
					const j = ny * tw + nx;
					if (prob[j] <= thresh) { boundary = true; continue; }
					if (!label[j]) { label[j] = next; stack[top++] = j; }
				}
				if (boundary) edge.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
			}
			if (edge.length < 4) continue;
			const r = minRect(hull(edge));
			if (Math.min(r.w, r.hgt) < minSide || sum / count < boxThresh) continue;
			const d = r.w * r.hgt * unclip / (2 * (r.w + r.hgt));
			const grown = {...r, w: r.w + 2 * d, hgt: r.hgt + 2 * d};
			if (Math.min(grown.w, grown.hgt) < minSide + 2) continue;
			boxes.push({quad: corners(grown).map(([x, y]) => [x * sx, y * sy]), score: sum / count});
		}
		return boxes;
	}
	function lineCrop(rgba, w, h, quad, height = 48) {
		const [tl, tr, br, bl] = quad;
		const cw = Math.max(Math.hypot(tr[0] - tl[0], tr[1] - tl[1]), Math.hypot(br[0] - bl[0], br[1] - bl[1]));
		const ch = Math.max(Math.hypot(bl[0] - tl[0], bl[1] - tl[1]), Math.hypot(br[0] - tr[0], br[1] - tr[1]));
		const turned = ch >= cw * 1.5, along = turned ? ch : cw, across = turned ? cw : ch;
		const width = Math.max(1, Math.min(3200, Math.ceil(height * along / Math.max(1, across))));
		const data = new Float32Array(3 * height * width);
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			let u = (x + .5) / width, v = (y + .5) / height;
			if (turned) { const t = u; u = 1 - v; v = t; }
			const px = tl[0] + (tr[0] - tl[0]) * u + (bl[0] - tl[0]) * v + (br[0] - tr[0] - bl[0] + tl[0]) * u * v;
			const py = tl[1] + (tr[1] - tl[1]) * u + (bl[1] - tl[1]) * v + (br[1] - tr[1] - bl[1] + tl[1]) * u * v;
			const fx = w <= 1 ? 0 : Math.min(w - 1, Math.max(0, px - .5)), fy = h <= 1 ? 0 : Math.min(h - 1, Math.max(0, py - .5));
			const x0 = Math.min(w - 1, fx | 0), x1 = Math.min(w - 1, x0 + 1), y0 = Math.min(h - 1, fy | 0), y1 = Math.min(h - 1, y0 + 1);
			const dx = fx - x0, dy = fy - y0, i00 = (y0 * w + x0) * 4, i01 = (y0 * w + x1) * 4, i10 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4, o = (y * width + x) * 3;
			for (let c = 0; c < 3; c++) {
				const val = (rgba[i00 + c] * (1 - dx) + rgba[i01 + c] * dx) * (1 - dy) + (rgba[i10 + c] * (1 - dx) + rgba[i11 + c] * dx) * dy;
				data[o + 2 - c] = val / 127.5 - 1;
			}
		}
		return {data, width, height, turned};
	}
	function turn(rgba, w, h, quarters) {
		const from = new Uint32Array(rgba.buffer, rgba.byteOffset, w * h), out = new Uint32Array(w * h), wide = quarters % 2 ? h : w;
		for (let y = 0, at = 0; y < h; y++) for (let x = 0; x < w; x++, at++) out[quarters === 1 ? x * wide + h - 1 - y : quarters === 2 ? w * h - 1 - at : (w - 1 - x) * wide + y] = from[at];
		return new Uint8ClampedArray(out.buffer);
	}
	function recBatch(crops, room = 0, height = 48) {
		const width = Math.max(320, ...crops.map(c => c.width + room)), data = new Float32Array(crops.length * 3 * height * width);
		crops.forEach((crop, n) => { for (let y = 0; y < height; y++) data.set(crop.data.subarray(y * crop.width * 3, (y + 1) * crop.width * 3), (n * height + y) * width * 3); });
		return {data, width};
	}
	function buildLexicon(packed) {
		if (typeof packed !== 'string' || !packed.length) return null;
		const root = {c: Object.create(null), w: 0}, T2 = '!#$%&()*+,-./0123456789:;=';
		let prev = '', i = 0;
		while (i < packed.length) {
			const code = packed.charCodeAt(i++);
			let rank, k;
			if (code >= 65 && code <= 90) { rank = 2; k = code - 65; }
			else { k = T2.indexOf(String.fromCharCode(code)); if (k < 0) continue; rank = 3; }
			let j = i;
			while (j < packed.length) { const c = packed.charCodeAt(j); if ((c >= 97 && c <= 122) || c === 39) j++; else break; }
			const word = prev.slice(0, k) + packed.slice(i, j);
			prev = word; i = j;
			let node = root;
			for (let m = 0; m < word.length; m++) { const ch = word[m]; node = node.c[ch] || (node.c[ch] = {c: Object.create(null), w: 0}); }
			if (!node.w || rank < node.w) node.w = rank;
		}
		return root;
	}
	function buildUserLexicon(words) {
		if (!words) return null;
		let root = null;
		for (const raw of words) {
			const w = String(raw || '').trim().toLowerCase();
			if (w.length < 2 || w.length > 32 || !/^[a-z]+(?:'[a-z]+)?$/.test(w)) continue;
			root ||= {c: Object.create(null), w: 0};
			let node = root;
			for (let i = 0; i < w.length; i++) { const ch = w[i]; node = node.c[ch] || (node.c[ch] = {c: Object.create(null), w: 0}); }
			node.w = 1;
		}
		return root;
	}
	function ctcDecode(probs, offset, steps, classes, dict, lexicon = null, userLex = null) {
		const LOG_ZERO = -1e9, TOPK = 10, MIN_P = 0.004, BEAM = 24;
		const logAdd = (a, b) => a <= LOG_ZERO / 2 ? b : b <= LOG_ZERO / 2 ? a : a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b));
		const isWord = ch => { const c = ch.charCodeAt(0); return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 39; };
		const charOf = c => c - 1 < dict.length ? dict[c - 1] : ' ';
		let gText = '', prev = 0, gSum = 0, minBestP = 1, asciiLetters = 0, otherLetters = 0;
		const gAt = [], stepData = (lexicon || userLex) ? new Array(steps) : null;
		for (let t = 0; t < steps; t++) {
			let best = 0, bestP = -Infinity; const row = offset + t * classes;
			const cands = stepData ? [] : null;
			for (let c = 0; c < classes; c++) {
				const p = probs[row + c];
				if (p > bestP) { bestP = p; best = c; }
				if (cands && c > 0 && p >= MIN_P) {
					if (cands.length < TOPK) { cands.push([c, p]); if (cands.length === TOPK) cands.sort((a, b) => b[1] - a[1]); }
					else if (p > cands[TOPK - 1][1]) { cands[TOPK - 1] = [c, p]; for (let k = TOPK - 1; k > 0 && cands[k][1] > cands[k - 1][1]; k--) { const tmp = cands[k]; cands[k] = cands[k - 1]; cands[k - 1] = tmp; } }
				}
			}
			if (bestP < minBestP) minBestP = bestP;
			if (cands) {
				if (cands.length < TOPK) cands.sort((a, b) => b[1] - a[1]);
				if (bestP >= .8 && best && isWord(charOf(best))) for (let k = cands.length - 1; k > 0; k--) if (!/[\p{L}\p{N}\s]/u.test(charOf(cands[k][0]))) cands.splice(k, 1);
				stepData[t] = {lp0: probs[row] > 1e-7 ? Math.log(probs[row]) : LOG_ZERO, cands: cands.map(([c, p]) => [c, Math.log(p), p])};
			}
			if (best && best !== prev) {
				const ch = charOf(best);
				gText += ch; gAt.push(t); gSum += bestP;
				const cc = ch.charCodeAt(0);
				if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122)) asciiLetters++;
				else if (cc >= 192) otherLetters++;
			}
			prev = best;
		}
		const greedy = {text: gText, at: gAt, score: gAt.length ? gSum / gAt.length : 0};
		if (!stepData || !asciiLetters || otherLetters > asciiLetters || minBestP >= 0.97) return greedy;
		const lookup = (trie, word) => {
			if (!trie) return 0;
			let n = trie;
			for (let i = 0; i < word.length; i++) { n = n.c[word[i]]; if (!n) return 0; }
			return n.w;
		};
		const wordReward = rawWord => {
			const w = rawWord.toLowerCase();
			if (!w || w.charCodeAt(0) < 97 || w.charCodeAt(0) > 122) return 0;
			const check = w.endsWith("'s") && w.length >= 4 ? w.slice(0, -2) : w;
			const rank = lookup(userLex, check) || lookup(lexicon, check);
			if (!rank) return 0;
			const len = rawWord.indexOf("'") >= 0 ? rawWord.replace(/'/g, '').length : rawWord.length;
			if (len <= 1) return rank === 1 ? 0.6 : 0.2;
			const base = rank === 1 ? 6.5 : rank === 2 ? 6.0 : 4.6;
			if (len === 2) return base * 0.45;
			if (len === 3) return base * 0.78;
			return base + Math.min(8, len - 3) * 0.6;
		};
		let beams = new Map([['', {text: '', at: [], sum: 0, pb: 0, pnb: LOG_ZERO, lm: 0, lastC: 0, word: '', n1: lexicon, n2: userLex, best: 0}]]);
		for (let t = 0; t < steps; t++) {
			const {lp0, cands} = stepData[t], next = new Map();
			const put = (key, pb, pnb, lm, lastC, word, n1, n2, at, sum, pathP) => {
				const cur = next.get(key);
				if (!cur) next.set(key, {text: key, pb, pnb, lm, lastC, word, n1, n2, at, sum, best: pathP});
				else {
					cur.pb = logAdd(cur.pb, pb); cur.pnb = logAdd(cur.pnb, pnb);
					if (pathP > cur.best) { cur.at = at; cur.sum = sum; cur.best = pathP; }
				}
			};
			const advance = (b, c, lp, p, fromProb) => {
				const ch = charOf(c), nText = b.text + ch;
				let nWord = b.word, n1 = b.n1, n2 = b.n2, nLm = b.lm;
				if (isWord(ch)) {
					const lc = ch.toLowerCase();
					if (b.word.length > 0 && ch >= 'A' && ch <= 'Z') {
						const prevC = b.word.charCodeAt(b.word.length - 1);
						if (prevC >= 97 && prevC <= 122) nLm -= 0.6;
					}
					nWord = b.word + ch;
					n1 = n1 ? (n1.c[lc] || null) : null;
					n2 = n2 ? (n2.c[lc] || null) : null;
				} else {
					if (b.word) nLm += wordReward(b.word);
					nWord = ''; n1 = lexicon; n2 = userLex;
				}
				const pathP = fromProb + lp;
				put(nText, LOG_ZERO, pathP, nLm, c, nWord, n1, n2, b.at.concat(t), b.sum + p, pathP);
			};
			for (const b of beams.values()) {
				const pTot = logAdd(b.pb, b.pnb);
				if (lp0 > LOG_ZERO / 2) put(b.text, pTot + lp0, LOG_ZERO, b.lm, b.lastC, b.word, b.n1, b.n2, b.at, b.sum, pTot + lp0);
				for (let i = 0; i < cands.length; i++) {
					const [c, lp, p] = cands[i];
					if (c === b.lastC) {
						if (b.pnb > LOG_ZERO / 2) put(b.text, LOG_ZERO, b.pnb + lp, b.lm, b.lastC, b.word, b.n1, b.n2, b.at, b.sum, b.pnb + lp);
						if (b.pb > LOG_ZERO / 2) advance(b, c, lp, p, b.pb);
					} else advance(b, c, lp, p, pTot);
				}
			}
			const arr = [...next.values()];
			for (let i = 0; i < arr.length; i++) {
				const b = arr[i];
				let pot = 0;
				if (b.word && (b.n1 || b.n2)) { pot = Math.min(b.word.length, 8) * 0.75 + ((b.n1?.w || b.n2?.w) ? 0.3 : 0); }
				b.rank = logAdd(b.pb, b.pnb) + b.lm + pot;
			}
			arr.sort((a, b) => b.rank - a.rank);
			beams = new Map();
			for (let i = 0; i < Math.min(BEAM, arr.length); i++) beams.set(arr[i].text, arr[i]);
		}
		let best = null, bestScore = -Infinity;
		for (const b of beams.values()) {
			let sc = logAdd(b.pb, b.pnb) + b.lm;
			if (b.word) sc += wordReward(b.word);
			if (sc > bestScore) { bestScore = sc; best = b; }
		}
		if (!best) return greedy;
		const score = best.at.length ? best.sum / best.at.length : 0;
		return {text: best.text, at: best.at, score: Math.max(score, greedy.score)};
	}
	function charSpans(text, at, steps, padded, cropWidth) {
		const step = padded / steps, spans = [], chars = [...text];
		chars.forEach((ch, i) => {
			const from = i ? (at[i - 1] + at[i] + 1) / 2 * step : Math.max(0, at[i] * step - step);
			const to = i < chars.length - 1 ? (at[i] + at[i + 1] + 1) / 2 * step : Math.min(cropWidth, (at[i] + 2) * step);
			const span = [Math.max(0, Math.min(1, from / cropWidth)), Math.max(0, Math.min(1, to / cropWidth))];
			for (let k = 0; k < ch.length; k++) spans.push(span);
		});
		return spans;
	}
	function readingOrder(lines) {
		const box = l => { const ys = l.quad.map(p => p[1]), xs = l.quad.map(p => p[0]); return {top: Math.min(...ys), bottom: Math.max(...ys), left: Math.min(...xs)}; };
		const rows = [];
		for (const line of lines.map(l => ({l, b: box(l)})).sort((a, b) => a.b.top - b.b.top)) {
			const row = rows.find(r => Math.min(r.bottom, line.b.bottom) - Math.max(r.top, line.b.top) > .5 * Math.min(r.bottom - r.top, line.b.bottom - line.b.top));
			if (row) { row.items.push(line); row.top = Math.min(row.top, line.b.top); row.bottom = Math.max(row.bottom, line.b.bottom); }
			else rows.push({top: line.b.top, bottom: line.b.bottom, items: [line]});
		}
		rows.sort((a, b) => a.top - b.top);
		return rows.flatMap(r => r.items.sort((a, b) => a.b.left - b.b.left).map(i => i.l));
	}
	function flatten(rgba) {
		let light = 0, weight = 0, clear = false;
		for (let i = 0; i < rgba.length; i += 4) { const a = rgba[i + 3]; if (a < 255) clear = true; light += a * (rgba[i] * .299 + rgba[i + 1] * .587 + rgba[i + 2] * .114); weight += a; }
		if (!clear) return;
		const back = weight && light / weight > 127.5 ? 0 : 255;
		for (let i = 0; i < rgba.length; i += 4) { const a = rgba[i + 3] / 255; for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(rgba[i + c] * a + back * (1 - a)); rgba[i + 3] = 255; }
	}
	const count = (text, letters) => text.match(letters)?.length || 0;
	const TWINS = Object.fromEntries(Array.from('\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0405\u0406\u0408\u0455\u0456\u0458', (letter, i) => [letter, 'ABEKMHOPCTYXaeopcyxSIJsij'[i]]));
	const latinTwin = text => text.replace(/\p{Script=Cyrillic}/gu, letter => TWINS[letter] || letter);
	const cyrillicText = text => count(text, /\p{Script=Cyrillic}/gu) * 2 > count(text, /\p{L}/gu);
	const provesCyrillic = text => cyrillicText(text) && /\p{Script=Cyrillic}{2}/u.test(text) && /\p{Script=Cyrillic}/u.test(latinTwin(text)) && !/\p{Script=Cyrillic}\p{Script=Latin}|\p{Script=Latin}\p{Script=Cyrillic}/u.test(text);
	function prices(text, spans, crop) {
		if (text.length < 4 || spans.length !== text.length || !/\d/.test(text)) return {text, spans};
		const middle = spans.map(([a, b]) => (a + b) / 2), step = middle.slice(1).map((x, i) => x - middle[i]), steps = step.filter((_, i) => text[i] !== ' ' && text[i + 1] !== ' ').sort((a, b) => a - b), usual = steps[steps.length - 1 >> 1] || 1;
		const price = new Uint8Array(text.length), before = new Set();
		for (const {0: whole, index} of text.matchAll(/\d(?:[\d.,]|[^\d\s.,](?=[.,]\d))*[.,]\d{2,3}(?!\d)/g)) {
			price.fill(1, index, index + whole.length);
			const digits = [...whole].flatMap((ch, k) => /[.,]/.test(ch) ? [] : [index + k]), from = middle[index] - usual * .8, to = middle[index + whole.length - 1] + usual * .8, stand = !crop ? [] : pieces(crop).map(([a, b]) => (a + b) / 2).filter(x => x > from && x < to);
			if (stand.length !== digits.length + 1) continue;
			const off = stand.map((_, out) => stand.filter((_, k) => k !== out).reduce((sum, x, k) => sum + Math.abs(x - middle[digits[k]]), 0)), out = off.indexOf(Math.min(...off));
			if (out > 0 && out < digits.length && step.slice(digits[out - 1], digits[out]).some(wide => wide > usual * 1.3)) before.add(digits[out]);
		}
		let said = '';
		const places = [], add = (ch, span) => { said += ch; places.push(span); };
		[...text].forEach((ch, i) => {
			if (before.has(i + 1) && /[.,]/.test(ch) || before.has(i) && !/[.,]/.test(text[i - 1])) add('?', [places.at(-1)[1], Math.max(places.at(-1)[1], spans[i][0])]);
			add(price[i] && /[^\d.,]/.test(ch) ? '?' : ch, spans[i]);
			if (i + 1 >= text.length || !/^[\p{L}\p{N}][\p{L}\p{N}.,]$/u.test(text.slice(i, i + 2)) || !/\d/.test(text.slice(i, i + 2))) return;
			const between = [spans[i][1], Math.max(spans[i][1], spans[i + 1][0])];
			if (/[\p{L}\p{N}]/u.test(text[i + 1]) && step[i] > usual * 1.65) add(' ', between);
		});
		return {text: said, spans: places};
	}
	function pieces({data, width, height}) {
		const light = new Float32Array(width * height); for (let i = 0; i < light.length; i++) light[i] = data[i * 3] + data[i * 3 + 1] + data[i * 3 + 2];
		const order = light.toSorted(), dark = order[order.length * .03 | 0], paper = order[order.length * .7 | 0], cut = paper - (paper - dark) * .5, found = [];
		if (paper - dark < .5) return [];
		for (let x = 0, from = -1, top = height, low = 0; x <= width; x++) {
			let ink = 0; if (x < width) for (let y = 3; y < height - 3; y++) if (light[y * width + x] < cut) { ink++; if (y < top) top = y; if (y > low) low = y; }
			if (ink) { if (from < 0) from = x; continue; }
			if (from >= 0) { if (top <= 3 && low >= height - 4) return []; if (top < height * .5 && low - top > height * .25) found.push([from, x]); }
			from = -1; top = height; low = 0;
		}
		const usual = found.map(([a, b]) => b - a).sort((a, b) => a - b)[found.length >> 1], whole = [];
		for (const [a, b] of found) { const last = whole.at(-1); if (last && a - last[1] <= 2 && b - last[0] <= usual * 1.15) last[1] = b; else whole.push([a, b]); }
		return whole.map(([a, b]) => [a / width, b / width]);
	}
	function read(rgba, w, h, {detector, recogniser, cyrillic, larger, korean}, {limit = 960, thresh = .2, boxThresh = .4, unclip = 1.4, floor = .5, batch = 6, doubt = .95, unsure = .92, likely = .1, trie = null, userWords = null, level = true, near = true, tell = null} = {}) {
		const t0 = Date.now();
		flatten(rgba);
		const find = (rgba, w, h) => {
			const boxes = [];
			const tileH = h > limit * 2 && h > w * 2 ? Math.min(h, Math.max(w * 2, limit * 2)) : h;
			const overlap = tileH < h ? Math.min(240, Math.max(64, tileH >> 3)) : 0, step = Math.max(1, tileH - overlap);
			for (let y0 = 0; y0 < h; y0 += step) {
				const sh = Math.min(tileH, h - y0);
				const slice = y0 === 0 && sh === h ? rgba : rgba.subarray(y0 * w * 4, (y0 + sh) * w * 4);
				const input = detInput(slice, w, sh, limit);
				const prob = detector.run(input.data, 1, input.th, input.tw).data;
				for (const b of detBoxes(prob, input.tw, input.th, input.sx, input.sy, {thresh, boxThresh, unclip})) {
					const quad = y0 ? b.quad.map(([x, y]) => [x, y + y0]) : b.quad;
					const ys = quad.map(pt => pt[1]), xs = quad.map(pt => pt[0]);
					const bt = Math.min(...ys), bb = Math.max(...ys), bl = Math.min(...xs), br = Math.max(...xs);
					const dup = overlap ? boxes.findIndex(e => Math.min(e.bb, bb) - Math.max(e.bt, bt) > .5 * Math.min(e.bb - e.bt, bb - bt) && Math.min(e.br, br) - Math.max(e.bl, bl) > .5 * Math.min(e.br - e.bl, br - bl)) : -1;
					if (dup < 0) boxes.push({quad, score: b.score, bt, bb, bl, br});
					else if (b.score > boxes[dup].score) boxes[dup] = {quad, score: b.score, bt, bb, bl, br};
				}
				if (y0 + sh >= h) break;
			}
			return boxes;
		};
		const boxes = find(rgba, w, h);
		if (near && boxes.length > 2) {
			const pad = Math.max(w, h) * .07 | 0, x0 = Math.max(0, Math.floor(Math.min(...boxes.map(box => box.bl)) - pad)), y0 = Math.max(0, Math.floor(Math.min(...boxes.map(box => box.bt)) - pad)), x1 = Math.min(w, Math.ceil(Math.max(...boxes.map(box => box.br)) + pad)), y1 = Math.min(h, Math.ceil(Math.max(...boxes.map(box => box.bb)) + pad)), wide = x1 - x0, high = y1 - y0;
			if (Math.max(w, h) > limit * 1.3 && Math.max(wide, high) < Math.max(w, h) * .45) {
				const part = new Uint8ClampedArray(wide * high * 4); for (let y = 0; y < high; y++) part.set(rgba.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x1) * 4), y * wide * 4);
				const found = read(part, wide, high, {detector, recogniser, cyrillic, larger, korean}, {limit, thresh, boxThresh, unclip, floor, batch, doubt, unsure, trie, userWords, level, near: false, tell});
				for (const line of found.lines) line.quad = line.quad.map(([x, y]) => [Math.round((x * wide + x0) / w * 1e4) / 1e4, Math.round((y * high + y0) / h * 1e4) / 1e4]);
				return found;
			}
		}
		const t1 = Date.now();
		let groups = 0;
		tell?.(level ? .15 : .3);
		if (level) {
			const long = box => Math.hypot(box.quad[1][0] - box.quad[0][0], box.quad[1][1] - box.quad[0][1]), tall = box => Math.hypot(box.quad[3][0] - box.quad[0][0], box.quad[3][1] - box.quad[0][1]), reach = box => Math.max(long(box), tall(box));
			const side = boxes.filter(box => tall(box) > long(box) * 1.5), all = boxes.reduce((sum, box) => sum + reach(box), 0), lying = side.length > 2 && side.reduce((sum, box) => sum + reach(box), 0) > all * .7;
			const thick = box => Math.min(long(box), tall(box)), group = lying ? side : boxes, usual = group.map(thick).sort((a, b) => a - b)[group.length >> 1];
			const probe = group.filter(box => thick(box) <= usual * 1.4).sort((a, b) => reach(b) - reach(a)).slice(0, 6), hear = (quarters, lines = probe, from = rgba, wide = w, high = h) => {
				const read = recognise(lines.map(({quad}) => ({crop: lineCrop(from, wide, high, quarters ? [quad[2], quad[3], quad[0], quad[1]] : quad)})), recogniser, 0, null, null);
				return {score: read.reduce((sum, {read}) => sum + read.line.score, 0) / read.length, text: read.map(({read}) => read.line.text).join('')};
			};
			if (probe.length > (lying ? 2 : 3)) {
				const straight = hear(0), other = lying || straight.score < .85 ? hear(2) : null, columns = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
				let quarters = lying ? other.score > straight.score ? 1 : straight.score > .6 && count(straight.text, columns) * 3 >= straight.text.length ? 0 : 3 : other && other.score > straight.score + .1 && other.score > .7 ? 2 : 0;
				if (lying ? quarters && Math.max(straight.score, other.score) < .8 : side.length > Math.max(2, boxes.length * .2) && straight.score < .85) {
					const turned = turn(rgba, w, h, 1), there = find(turned, h, w), level = list => list.filter(box => long(box) > tall(box) * 3), sum = list => list.reduce((all, box) => all + long(box), 0), found = level(there).sort((a, b) => long(b) - long(a)).slice(0, 6);
					if (found.length > 2 && sum(level(there)) > sum(level(boxes)) * 1.5) quarters = hear(0, found, turned, h, w).score >= hear(2, found, turned, h, w).score ? 1 : 3;
				}
				if (quarters) {
					const wide = quarters % 2 ? h : w, high = quarters % 2 ? w : h, found = read(turn(rgba, w, h, quarters), wide, high, {detector, recogniser, cyrillic, larger, korean}, {limit, thresh, boxThresh, unclip, floor, batch, doubt, unsure, trie, userWords, level: false, near, tell});
					for (const line of found.lines) line.quad = line.quad.map(([x, y]) => quarters === 1 ? [y, Math.round((1 - x) * 1e4) / 1e4] : quarters === 2 ? [Math.round((1 - x) * 1e4) / 1e4, Math.round((1 - y) * 1e4) / 1e4] : [Math.round((1 - y) * 1e4) / 1e4, x]);
					return found;
				}
			}
		}
		const userLex = buildUserLexicon(userWords);
		const crops = boxes.map(box => ({box, crop: lineCrop(rgba, w, h, box.quad)})).sort((a, b) => a.crop.width - b.crop.width);
		function recognise(group, {run, dict}, room, lexicon, words) {
			return Array.from({length: Math.ceil(group.length / batch)}, (_, at) => {
				tell?.(Math.min(.95, .3 + .65 * groups++ / (Math.ceil(boxes.length / batch) * 2 + 1)));
				const strips = group.slice(at * batch, (at + 1) * batch), padded = recBatch(strips.map(s => s.crop), room), {data, steps, classes} = run(padded.data, strips.length, 48, padded.width);
				return strips.map((strip, k) => ({strip, read: {line: ctcDecode(data, k * steps * classes, steps, classes, dict, lexicon, words), steps, padded: padded.width}}));
			}).flat();
		}
		for (const {strip, read} of recognise(crops, recogniser, 0, trie, userLex)) Object.assign(strip, read, {first: read.line.text});
		const reread = (group, reader, lexicon, words, fits, room = 0) => {
			for (const {strip, read} of recognise(group, reader, 0, lexicon, words)) if (read.line.score > strip.line.score - room && fits(read.line.text)) Object.assign(strip, read);
		};
		const hangul = text => count(text, /\p{Script=Hangul}/gu) * 2 > count(text, /\p{L}/gu);
		if (korean) reread(crops.filter(c => c.line.score < unsure && /\p{Script=Han}/u.test(c.first)), korean, null, null, hangul);
		const sure = crops.filter(c => c.line.score >= doubt), again = recognise(crops.filter(c => c.line.score < doubt && !hangul(c.line.text)), cyrillic, 48, null, null);
		if (again.some(({strip, read: {line}}) => line.score > strip.line.score && provesCyrillic(line.text))) {
			const all = again.concat(recognise(sure, cyrillic, 48, null, null)), take = room => { for (const {strip, read} of all)
				if (cyrillicText(read.line.text) && (read.line.score > strip.line.score - room || latinTwin(read.line.text) === strip.line.text)) Object.assign(strip, read); };
			take(0);
			if (crops.filter(c => cyrillicText(c.line.text)).length * 2 > crops.length) take(likely);
		}
		const unread = () => crops.filter(c => c.line.score < unsure && !cyrillicText(c.line.text)), chinese = c => /\p{Script=Han}/u.test(c.first), unfinished = unread().length > 0;
		if (larger) reread(unread().filter(c => !hangul(c.line.text) && (larger.dict.includes('\u306e') || !chinese(c))), larger, trie, userLex, () => true);
		const beside = script => crops.some(c => count(c.line.text, script) > 1);
		if (korean && beside(/\p{Script=Hangul}/gu)) reread(crops.filter(c => c.line.score < doubt && !hangul(c.line.text)), korean, null, null, hangul, likely);
		if (larger && beside(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)) reread(crops.filter(c => c.line.score < doubt && c.line.score >= unsure), larger, trie, userLex, () => true);
		const lines = [];
		for (const {box, crop, line, steps, padded} of crops) {
			const text = line.text.trim();
			const tall = ({quad: [corner, , , under]}) => Math.hypot(under[0] - corner[0], under[1] - corner[1]), edge = tall(box) / 3;
			const cut = !crop.turned && (box.bt < edge || box.bb > h - edge) && crops.some(c => c.line.score >= .8 && c.box.br - c.box.bl > box.br - box.bl && tall(c.box) > tall(box) * 1.3);
			if (!text || line.score < (cut ? .8 : floor)) continue;
			const lead = line.text.length - line.text.trimStart().length;
			const spans = charSpans(line.text, line.at, steps, padded, crop.width).slice(lead, lead + text.length);
			const quad = crop.turned ? [box.quad[1], box.quad[2], box.quad[3], box.quad[0]] : box.quad;
			const given = prices(text, spans, crop);
			lines.push({text: given.text, score: Math.round(line.score * 1000) / 1000, quad: quad.map(([x, y]) => [Math.round(x / w * 1e4) / 1e4, Math.round(y / h * 1e4) / 1e4]), spans: given.spans.map(([a, b]) => [Math.round(a * 1e4) / 1e4, Math.round(b * 1e4) / 1e4])});
		}
		return {lines: readingOrder(lines), unfinished, ms: {detect: t1 - t0, recognise: Date.now() - t1}, boxes: boxes.length};
	}
	function uprightTurn(lines, width, height) {
		const ways = [0, 0, 0, 0];
		for (const {quad: [a, b], text} of lines) { const x = (b[0] - a[0]) * width, y = (b[1] - a[1]) * height; ways[Math.abs(x) >= Math.abs(y) ? x >= 0 ? 0 : 2 : y > 0 ? 3 : 1] += text.length; }
		const most = Math.max(...ways), quarters = ways.indexOf(most);
		const text = lines.map(line => line.text).join('');
		return quarters === 3 && count(text, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) * 3 >= text.length || most < ways.reduce((a, b) => a + b, 0) * .7 ? 0 : quarters;
	}
	function upright(page) {
		const {rgba, width, height, reading} = page, quarters = uprightTurn(reading.lines, width, height);
		if (!quarters) return page;
		const wide = quarters % 2 ? height : width, high = quarters % 2 ? width : height;
		return {...page, rgba: turn(rgba, width, height, quarters), width: wide, height: high, reading: {...reading, width: wide, height: high, lines: reading.lines.map(line => ({...line, quad: line.quad.map(([x, y]) => quarters === 1 ? [1 - y, x] : quarters === 2 ? [1 - x, 1 - y] : [y, 1 - x])}))}};
	}
	async function open(wasm) {
		const {instance: {exports: kernel}} = await WebAssembly.instantiate(wasm), {memory} = kernel, TOGETHER = 24;
		let top = 65536, floor = top;
		const take = bytes => {
			const at = top, short = (top += bytes + 63 & ~63) - memory.buffer.byteLength;
			if (short > 0) memory.grow(Math.ceil(short / 65536));
			return at;
		};
		const networks = {};
		networks.add = (name, files) => {
			top = floor;
			const parts = files.map(file => { const length = new DataView(file).getUint32(0, true); return {...JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, length))), weights: new Uint8Array(file, 4 + length)}; });
			const plan = parts[0].plan, letters = parts.flatMap(part => part.letters), rows = parts.slice(1).map(part => part.plan[0]), size = o => o.numbers ? o.numbers * 4 : o.panels * (8 + o.each) * 4;
			if (rows.length) plan.push({...rows[0], panels: rows.reduce((sum, o) => sum + o.panels, 0)});
			for (const o of plan) if (o.panels || o.numbers) o.weights = take(size(o));
			const held = top, scales = take(32), at = take(Math.max(...parts.map(part => part.weights.length)));
			let to = plan.at(-1).weights;
			parts.forEach((part, p) => {
				new Uint8Array(memory.buffer, at, part.weights.length).set(part.weights);
				let from = at;
				for (const o of p ? part.plan : rows.length ? plan.slice(0, -1) : plan) {
					if (!o.panels && !o.numbers) continue;
					const place = p ? to : o.weights;
					from = o.numbers ? kernel.expand(from, place, 1, o.numbers - 8, 0, scales) : kernel.expand(from, place, o.panels, o.each, o.bytes || 0, scales);
					if (p) to += size(o);
				}
			});
			floor = top = held;
			networks[name] = {dict: letters, run: (...picture) => run(plan, ...picture)};
		};
		function run(plan, pixels, n, h, w) {
			const places = [], sizes = [], input = {h, w, c: 12};
			let room = 0;
			const shape = (o, {h, w, c}, wide) => {
				if (o.kh) { h = o.op === 'AVG' ? h / o.sy | 0 : Math.ceil(h / o.sy); w = o.op === 'AVG' ? w / o.sx | 0 : Math.ceil(w / o.sx); }
				if (o.op === 'SPREAD') return {h: h * 2, w: w * 2, c: o.c * 4};
				if (o.op === 'PUT') return {h: h * o.times, w: w * o.times, c: o.c * 4};
				return {h: o.op === 'MEAN' ? 1 : h, w: o.op === 'MEAN' ? 1 : w, c: o.op === 'CONV' ? o.panels * 32 : o.op === 'ATTEND' ? c / 3 : c};
			};
			const fit = (place, v) => { places[place] = v; sizes[place] = Math.max(sizes[place] || 0, n * v.h * v.w * v.c); };
			fit(0, input);
			for (const o of plan) {
				const a = places[o.a];
				room = Math.max(room, o.kh ? TOGETHER * o.kh * o.kw * a.c : 0, o.op === 'SPREAD' ? a.w * o.panels * 32 : 0, o.op === 'ATTEND' ? (2 * o.d + 1) * (a.h * a.w * 4 + 15 & ~15) : 0);
				fit(o.out, shape(o, a));
			}
			top = floor;
			const spare = take(room + 64), at = sizes.map(size => take(size + 64));
			new Float32Array(memory.buffer, at[0], pixels.length).set(pixels);
			places[0] = input;
			for (const o of plan) {
				const a = places[o.a], b = places[o.b], t = shape(o, a), act = o.act || 0, area = t.h * t.w, row = t.w * t.c;
				const windows = (x, line, from, m) => kernel.windows(x, a.h, a.w, a.c, o.kh, o.kw, line, from, o.sx, m, spare);
				if (o.op === 'CONV' && !o.kh) kernel.dense(at[o.a], a.c, n * area, o.cin * 4, o.weights, at[o.out], t.c, act);
				else for (let i = 0; i < n; i++) {
					const x = at[o.a] + i * a.h * a.w * a.c, y = at[o.out] + i * area * t.c, z = b && at[o.b] + i * b.h * b.w * b.c;
					if (o.op === 'CONV') {
						const window = o.kh * o.kw * a.c;
						for (let j = 0; j < t.h; j++) for (let k = 0; k < t.w; k += TOGETHER) {
							const m = Math.min(TOGETHER, t.w - k);
							windows(x, j * o.sy - o.ph, k * o.sx - o.pw, m);
							kernel.dense(spare, window, m, window, o.weights, y + j * row + k * t.c, t.c, act);
						}
					}
					else if (o.op === 'DEPTH') for (let j = 0; j < t.h; j++) {
						const line = j * o.sy - o.ph, inside = line >= 0 && line + o.kh <= a.h;
						const first = Math.min(t.w, inside ? Math.ceil(o.pw / o.sx) : t.w), last = Math.max(first, inside ? Math.floor((a.w - o.kw + o.pw) / o.sx) + 1 : t.w);
						if (last > first) kernel.depth(x + (line * a.w + first * o.sx - o.pw) * a.c, a.w * a.c, a.c, o.sx * a.c, last - first, o.kh, o.kw, o.weights, y + j * row + first * t.c);
						for (const [k0, k1] of [[0, first], [last, t.w]]) for (let k = k0; k < k1; k += TOGETHER) {
							const m = Math.min(TOGETHER, k1 - k);
							windows(x, line, k * o.sx - o.pw, m);
							kernel.depth(spare, o.kw * a.c, a.c, o.kh * o.kw * a.c, m, o.kh, o.kw, o.weights, y + j * row + k * t.c);
						}
						kernel.activate(act, y + j * row, y + (j + 1) * row, t.c);
					}
					else if (o.op === 'SPREAD') for (let j = 0; j < a.h; j++) {
						const line = y + 2 * j * row;
						kernel.dense(x + j * a.w * a.c, a.c, a.w, o.cin * 4, o.weights, spare, o.panels * 32, 0);
						kernel.spread(spare, o.panels * 32, a.w, t.c, line, row);
						kernel.activate(act, line, line + 2 * row, t.c);
					}
					else if (o.op === 'ADD') kernel.lay(x, z, t.h, t.w, t.c, o.times, y, t.c);
					else if (o.op === 'PUT') kernel.lay(0, x, t.h, t.w, a.c, o.times, y + o.at * 4, t.c);
					else if (o.op === 'SCALE') kernel.scale(x, x + area * t.c, z, t.c, y);
					else if (o.op === 'MEAN') kernel.mean(x, a.h, a.w * a.c, a.c, 1 / (a.h * a.w), y);
					else if (o.op === 'MAX2') kernel.greatest(x, a.h, a.w, a.c, y);
					else if (o.op === 'AVG') for (let j = 0; j < t.h; j++) for (let k = 0; k < t.w; k++) {
						windows(x, j * o.sy, k * o.sx, 1);
						kernel.mean(spare, o.kh, o.kw * a.c, a.c, 1 / (o.kh * o.kw), y + j * row + k * t.c);
					}
					else if (o.op === 'NORM') kernel.norm(x, x + area * t.c, t.c, 4 / t.c, o.least, o.weights, y);
					else if (o.op === 'ATTEND') for (let head = 0; head < o.heads; head++) kernel.attend(x, area, t.c, head * o.d * 4, o.d, o.root, spare, area * 4 + 15 & ~15, y);
				}
				if (o.gain) kernel.adjust(at[o.out], at[o.out] + n * area * t.c, o.gain, o.shift);
				places[o.out] = t;
			}
			const last = plan.at(-1).out, {h: high, w: wide, c} = places[last];
			return {data: new Float32Array(memory.buffer, at[last], n * high * wide * c / 4), steps: high * wide, classes: c / 4};
		}
		return networks;
	}
	return {detInput, detBoxes, lineCrop, turn, uprightTurn, upright, recBatch, buildLexicon, buildUserLexicon, ctcDecode, charSpans, prices, readingOrder, open, read, hull, minRect, corners, flatten};
}

function ocrWorkerMain(scope, core) {
	'use strict';
	function shut() { throw new Error('The text reader cannot reach the network'); }
	const doors = {fetch: () => Promise.reject(new Error('The text reader cannot reach the network'))};
	for (const door of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'Worker', 'SharedWorker', 'importScripts']) doors[door] = shut;
	for (const door of Object.keys(doors).concat('caches')) for (let holder = scope; holder; holder = Object.getPrototypeOf(holder)) {
		if (!Object.hasOwn(holder, door)) continue;
		Object.defineProperty(holder, door, door === 'caches' ? {get: shut, configurable: false} : {value: doors[door], writable: false, configurable: false});
	}
	let networks = null, settings = null, trie = null;
	scope.onmessage = async event => {
		const {id, type} = event.data || {};
		const answer = (value, transfer) => scope.postMessage({id, ok: true, ...value}, transfer || []);
		try {
			if (type === 'open') {
				const {wasm, readers, reading, lexicon} = event.data;
				networks = await core.open(wasm);
				for (const [name, files] of Object.entries(readers)) networks.add(name, files);
				settings = reading;
				trie = lexicon ? core.buildLexicon(lexicon) : null;
				answer({opened: true});
				return;
			}
			if (type === 'read') {
				if (!networks) throw new Error('The text reader is not open');
				const {width, height, rgba, userWords, tell} = event.data;
				answer({...core.read(new Uint8ClampedArray(rgba), width, height, networks, {...settings, trie, userWords, tell: tell ? part => scope.postMessage({id, part}) : null}), width, height});
				return;
			}
			throw new Error('Unknown text reader request');
		} catch (error) {
			scope.postMessage({id, ok: false, error: String(error && error.message || error)});
		}
	};
}
export function ocrWorkerSource() {
	return '"use strict";\n(' + ocrWorkerMain.toString() + ')(self, (' + ocrCore.toString() + ')());\n';
}

const OCR_SVG_ATTR = /\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
function svgAttrMap(tag) {
	const map = new Map();
	for (const match of tag.matchAll(OCR_SVG_ATTR)) map.set(match[1].toLowerCase(), match[2] ?? match[3]);
	return map;
}
function isRuledGuideLine(tag, viewWidth) {
	const attrs = svgAttrMap(tag);
	if (/\b(?:ink-type-writing-line|writing-line|guide-line)\b/i.test(attrs.get('class') || '')) return true;
	const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(k => Number(attrs.get(k)));
	if (![x1, y1, x2, y2].every(Number.isFinite) || Math.abs(y1 - y2) > 1.5 || !(viewWidth > 0) || Math.abs(x2 - x1) < viewWidth * 0.5) return false;
	const so = attrs.has('stroke-opacity') ? Number(attrs.get('stroke-opacity')) : 1;
	const op = attrs.has('opacity') ? Number(attrs.get('opacity')) : 1;
	return (Number.isFinite(so) && so < 0.75) || (Number.isFinite(op) && op < 0.75);
}
function stripTextureBackgrounds(text) {
	const openRe = /<g\b[^>]*\bdata-rapier-background\s*=\s*["']texture["'][^>]*>/gi, tagRe = /<(\/?)g(?:\s[^>]*)?>/gi;
	let out = '', at = 0, m;
	while ((m = openRe.exec(text))) {
		out += text.slice(at, m.index);
		tagRe.lastIndex = m.index + m[0].length;
		let depth = 1, end = text.length, t;
		while ((t = tagRe.exec(text))) {
			if (t[1]) { if (--depth === 0) { end = t.index + t[0].length; break; } }
			else if (!/\/>$/.test(t[0])) depth++;
		}
		const inner = text.slice(m.index + m[0].length, end - 4)
			.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '')
			.replace(/<rect\b[^>]*(?:\bfill|\bfilter)\s*=\s*["']url\([^"']+\)["'][^>]*\/?>(?:\s*<\/rect>)?/gi, '');
		out += m[0] + inner + '</g>';
		at = openRe.lastIndex = end;
	}
	return out + text.slice(at);
}
const OCR_SVG_FMT = n => (Math.round(n * 100) / 100).toString();
function svgCenterline(pts) {
	if (!pts?.length) return '';
	if (pts.length === 1) return 'M' + OCR_SVG_FMT(pts[0][0]) + ',' + OCR_SVG_FMT(pts[0][1]) + 'L' + OCR_SVG_FMT(pts[0][0]) + ',' + OCR_SVG_FMT(pts[0][1]);
	if (pts.length === 2) return 'M' + OCR_SVG_FMT(pts[0][0]) + ',' + OCR_SVG_FMT(pts[0][1]) + 'L' + OCR_SVG_FMT(pts[1][0]) + ',' + OCR_SVG_FMT(pts[1][1]);
	let d = 'M' + OCR_SVG_FMT(pts[0][0]) + ',' + OCR_SVG_FMT(pts[0][1]);
	for (let i = 1; i < pts.length - 1; i++) {
		d += 'Q' + OCR_SVG_FMT(pts[i][0]) + ',' + OCR_SVG_FMT(pts[i][1]) + ' ' + OCR_SVG_FMT((pts[i][0] + pts[i + 1][0]) / 2) + ',' + OCR_SVG_FMT((pts[i][1] + pts[i + 1][1]) / 2);
	}
	const last = pts[pts.length - 1];
	return d + 'L' + OCR_SVG_FMT(last[0]) + ',' + OCR_SVG_FMT(last[1]);
}
function thinWideStrokes(text) {
	const meta = /<metadata\b[^>]*\bid\s*=\s*["']rapier-draw["'][^>]*>([\s\S]*?)<\/metadata>/i.exec(text);
	if (meta) {
		try {
			const raw = meta[1].replace(/&(lt|gt|quot|apos|amp);/g, (_, k) => ({lt: '<', gt: '>', quot: '"', apos: "'", amp: '&'}[k]));
			const recipe = JSON.parse(raw);
			if (Array.isArray(recipe?.strokes) && Array.isArray(recipe?.shapes)) {
				const items = [], heights = [];
				for (const sh of recipe.shapes) {
					if (sh.hidden || sh.stroke == null || !(sh.asDrawn || sh.recognized === 'ink')) continue;
					if (sh.brush && sh.brush !== 'brush' && sh.brush !== 'ink') continue;
					const pts = recipe.strokes[sh.stroke]?.pts;
					if (!Array.isArray(pts) || !pts.length) continue;
					const nib = Number(sh.nib ?? recipe.nib ?? 9);
					if (!(nib > 0)) continue;
					let minY = Infinity, maxY = -Infinity;
					for (const p of pts) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
					const h = maxY - minY;
					if (h > 4) heights.push(h);
					items.push({id: sh.id, pts, nib});
				}
				if (heights.length) {
					heights.sort((a, b) => a - b);
					const hRef = heights[Math.min(heights.length - 1, Math.floor(heights.length * 0.65))];
					const target = Math.max(0.5, hRef * 0.085);
					const wide = new Map();
					for (const item of items) if (item.nib > target * 1.25) wide.set(item.id, item);
					if (wide.size) {
						const width = OCR_SVG_FMT(target);
						return text.replace(/<g\b([^>]*\bdata-shape-id\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/g>/gi, (whole, attrs, id, inner) => {
							const item = wide.get(id);
							if (!item) return whole;
							const fm = /\bfill\s*=\s*["']([^"']+)["']/i.exec(inner), sm = /\bstroke\s*=\s*["']([^"']+)["']/i.exec(inner);
							const color = fm && fm[1] !== 'none' ? fm[1] : sm && sm[1] !== 'none' ? sm[1] : '#121212';
							const d = svgCenterline(item.pts);
							return d ? '<g' + attrs + '><path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="' + width + '" stroke-linecap="round" stroke-linejoin="round"/></g>' : whole;
						});
					}
				}
			}
		} catch (_) {}
		return text;
	}
	const stroked = [], heights = [];
	for (const match of text.matchAll(/<path\b([^>]*)\/?>/gi)) {
		const attrs = svgAttrMap(match[1]);
		if (attrs.get('fill') !== 'none' || !attrs.get('stroke') || attrs.get('stroke') === 'none') continue;
		const sw = Number(attrs.get('stroke-width'));
		if (!(sw > 0)) continue;
		const nums = (attrs.get('d') || '').match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)/g);
		if (!nums || nums.length < 4) continue;
		let minY = Infinity, maxY = -Infinity;
		for (let i = 1; i < nums.length; i += 2) { const y = Number(nums[i]); if (y < minY) minY = y; if (y > maxY) maxY = y; }
		if (maxY - minY > 4) heights.push(maxY - minY);
		stroked.push({start: match.index, end: match.index + match[0].length, tag: match[0], sw});
	}
	if (!heights.length) return text;
	heights.sort((a, b) => a - b);
	const target = Math.max(0.5, heights[Math.min(heights.length - 1, Math.floor(heights.length * 0.65))] * 0.085);
	const width = OCR_SVG_FMT(target);
	let out = '', at = 0;
	for (const row of stroked) {
		if (row.sw <= target * 1.35) continue;
		out += text.slice(at, row.start) + row.tag.replace(/(\bstroke-width\s*=\s*["'])[^"']*(["'])/i, '$1' + width + '$2');
		at = row.end;
	}
	return at ? out + text.slice(at) : text;
}
export function prepareSvgForOcr(bytes) {
	const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let text;
	try { text = new TextDecoder('utf-8', {fatal: true}).decode(input); } catch (_) { return input.slice(); }
	const root = /<svg(?=\s|\/?>)((?:[^<>"']|"[^"]*"|'[^']*')*)>/i.exec(text);
	if (!root) return input.slice();
	const attrs = svgAttrMap(root[1]);
	const box = attrs.get('viewbox')?.trim().split(/[\s,]+/).map(Number);
	const hasBox = box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
	const viewWidth = hasBox ? box[2] : 0;
	if (hasBox) {
		const num = value => { const m = value && /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:px)?$/i.exec(value.trim()); const n = m ? Number(m[1]) : NaN; return n > 0 ? n : null; };
		let w = num(attrs.get('width')), h = num(attrs.get('height'));
		const ratio = box[2] / box[3];
		if (w == null && h == null || (w != null && w < box[2])) { w = box[2]; h = box[3]; }
		else if (w == null) w = h * ratio;
		else if (h == null) h = w / ratio;
		w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
		let tag = root[0];
		for (const [name, value] of [['width', w], ['height', h]]) {
			if (attrs.get(name) === String(value)) continue;
			tag = attrs.has(name)
				? tag.replace(OCR_SVG_ATTR, (whole, key) => key.toLowerCase() === name ? ' ' + name + '="' + value + '"' : whole)
				: tag.replace(/\s*\/?>(?=$)/, close => ' ' + name + '="' + value + '"' + close);
		}
		if (!attrs.has('xmlns')) tag = tag.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
		text = text.slice(0, root.index) + tag + text.slice(root.index + root[0].length);
	}
	text = thinWideStrokes(text);
	text = text.replace(/<metadata\b[^>]*>[\s\S]*?<\/metadata>/gi, '');
	text = text.replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{(?:[^{}]*|\{[^{}]*\})*\}/gi, '');
	text = stripTextureBackgrounds(text);
	text = text.replace(/<line\b[^>]*\/?>(?:\s*<\/line>)?/gi, tag => isRuledGuideLine(tag, viewWidth) ? '' : tag);
	return new TextEncoder().encode(text);
}

export function pictureText(reading) {
	return (reading && Array.isArray(reading.lines) ? reading.lines : []).map(line => String(line.text || '')).filter(Boolean).join('\n');
}
function oneEditWord(a, b) {
	if (a === b) return false;
	if (/[\uD800-\uDBFF]/.test(a + b)) { a = [...a]; b = [...b]; }
	if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
	let i = 0; while (i < a.length && a[i] === b[i]) i++;
	let j = i;
	if (a.length < b.length) j++;
	else if (a.length > b.length) i++;
	else if (a[i] === b[i + 1] && a[i + 1] === b[i]) { i += 2; j += 2; }
	else { i++; j++; }
	while (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
	return i === a.length && j === b.length;
}
function isFuzzyWord(word) {
	return /^[\p{L}']+$/u.test(word) && (word.includes("'") ? word.replace(/'/g, '').length : word.length) >= 5;
}
let pictureGraphemes;
export function pictureFold(s) {
	return _rapierUnicodeFold(s);
}
export function pictureMarks(reading, needle, fold = pictureFold, limit = Infinity) {
	const want = fold(needle), marks = [];
	if (!want || !(limit > 0) || !reading || !Array.isArray(reading.lines)) return marks;
	const lines = reading.lines, from = [];
	let folded = '';
	lines.forEach((line, row) => {
		const text = String(line.text || ''), whole = fold(text), units = [];
		let start = 0;
		const segments = /[^\x00-\x7f]/.test(text) ? Array.from((pictureGraphemes ||= new Intl.Segmenter(undefined, {granularity: 'grapheme'})).segment(text), item => item.segment) : text;
		for (const character of segments) {
			const end = start + character.length, part = fold(character);
			if (!part && units.length) units.at(-1)[2] = end;
			for (let at = 0; at < part.length; at++) units.push([row, start, end]);
			start = end;
		}
		if (row) { folded += ' '; from.push(null); }
		folded += whole;
		for (let at = 0; at < whole.length; at++) from.push(units.length === whole.length ? units[at] : [row, Math.min(at, text.length - 1), Math.min(at + 1, text.length)]);
	});
	const emit = (start, end) => {
		for (let k = start; k < end;) {
			if (!from[k]) { k++; continue; }
			const row = from[k][0], first = from[k][1];
			let last = from[k][2] - 1;
			for (; k < end && from[k]?.[0] === row; k++) last = Math.max(last, from[k][2] - 1);
			const line = lines[row], [a, b] = line.spans?.[first] && line.spans?.[last] ? [line.spans[first][0], line.spans[last][1]] : [0, 1];
			const [tl, tr, br, bl] = line.quad, lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
			marks.push([lerp(tl, tr, a), lerp(tl, tr, b), lerp(bl, br, b), lerp(bl, br, a)]);
			if (marks.length >= limit) return true;
		}
		return false;
	};
	const exact = [];
	for (let at = folded.indexOf(want); at >= 0; at = folded.indexOf(want, at + Math.max(1, want.length))) {
		exact.push([at, at + want.length]);
		if (emit(at, at + want.length)) return marks;
	}
	const qWords = [...want.matchAll(/[\p{L}\p{N}']+/gu)].map(m => m[0]);
	if (qWords.length && qWords.some(isFuzzyWord)) {
		const trimmed = want.trim(), single = qWords.length === 1 && trimmed === qWords[0];
		const multi = qWords.length > 1 && trimmed === qWords.join(' ');
		if (single || multi) {
			const tokens = [...folded.matchAll(/[\p{L}\p{N}']+/gu)].map(m => ({text: m[0], start: m.index, end: m.index + m[0].length}));
			const overlaps = (s, e) => exact.some(([a, b]) => s < b && e > a);
			for (let i = 0; i + qWords.length <= tokens.length; i++) {
				let ok = true, anyFuzzy = false;
				for (let j = 0; j < qWords.length; j++) {
					const qw = qWords[j], tw = tokens[i + j].text;
					if (qw === tw) continue;
					if (isFuzzyWord(qw) && oneEditWord(qw, tw)) { anyFuzzy = true; continue; }
					ok = false; break;
				}
				if (!ok || !anyFuzzy) continue;
				const start = tokens[i].start, end = tokens[i + qWords.length - 1].end;
				if (overlaps(start, end)) continue;
				if (emit(start, end)) return marks;
			}
		}
	}
	return marks;
}

export async function pictureDigest(bytes) {
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function completeReading(reading) {
	return !!reading && Number.isInteger(reading.width) && reading.width > 0 && Number.isInteger(reading.height) && reading.height > 0 &&
		Array.isArray(reading.lines) && reading.lines.every(line => line && typeof line.text === 'string' &&
			Array.isArray(line.quad) && line.quad.length === 4 && line.quad.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)) &&
			Array.isArray(line.spans) && line.spans.length === line.text.length && line.spans.every(span => Array.isArray(span) && span.length === 2 &&
				span.every(Number.isFinite) && span[0] >= 0 && span[0] <= span[1] && span[1] <= 1));
}

export function createPictureReadings({store, read, available, close = () => {}}) {
	const readings = new Map(), pending = new Map(), older = new Set();
	let turn = 0, renewed = 0, work = Promise.resolve(), writes = Promise.resolve(), clearing = Promise.resolve();
	const live = ticket => ticket === turn && available();
	function write(action) {
		const next = writes.then(action);
		writes = next.catch(() => {});
		return next;
	}
	async function saved(key, ticket, asked) {
		if (!live(ticket)) return null;
		if (readings.has(key) && !(asked && older.has(key))) return readings.get(key);
		const kept = await store.get(key).catch(() => null);
		if (!live(ticket) || kept?.version !== OCR_VERSION || !completeReading(kept.reading)) return null;
		if (kept.reads === OCR_READS) older.delete(key); else if (asked) return null; else older.add(key);
		readings.set(key, kept.reading);
		return kept.reading;
	}
	async function cached(source) {
		const ticket = turn;
		if (!live(ticket)) return null;
		await clearing;
		const key = await pictureDigest(source.bytes);
		return saved(key, ticket);
	}
	async function reading(source, asked = false) {
		const ticket = turn;
		if (!live(ticket)) return null;
		await clearing;
		const key = await pictureDigest(source.bytes);
		if (!live(ticket)) return null;
		if (readings.has(key) && !(asked && older.has(key))) return readings.get(key);
		if (pending.has(key)) return pending.get(key);
		const request = (async () => {
			const held = await saved(key, ticket, asked);
			if (held || !live(ticket)) return held;
			let answer, began;
			do {
				began = renewed;
				const next = work.then(async () => live(ticket) ? read(source, () => live(ticket)) : null);
				work = next.catch(() => {});
				answer = await next;
				if (!live(ticket) || !completeReading(answer)) return null;
			} while (answer.unfinished && began !== renewed);
			await write(() => live(ticket) && !answer.unfinished ? store.put(key, {version: OCR_VERSION, reads: OCR_READS, reading: answer}) : null).catch(() => {});
			if (!live(ticket)) return null;
			if (!answer.unfinished || began === renewed) { readings.set(key, answer); older.delete(key); }
			return answer;
		})().catch(error => { if (!live(ticket)) return null; throw error; });
		pending.set(key, request);
		try { return await request; }
		finally { if (pending.get(key) === request) pending.delete(key); }
	}
	function renew() {
		renewed++;
		const old = [...readings].filter(([, reading]) => reading.unfinished);
		for (const [key] of old) readings.delete(key);
		return old.length > 0;
	}
	function pause() {
		turn++;
		pending.clear(); readings.clear(); work = Promise.resolve();
		close();
	}
	function forget() {
		pause();
		clearing = write(async () => {
			for (const key of await store.keys()) await store.remove(key);
		});
		return clearing;
	}
	return {reading, cached, readings, renew, pause, forget};
}

export function createOcrReader(provider, openWorker, later = {whole: true, bytes: async () => ({})}) {
	let worker = null, opening = null, whole = false;
	function close() {
		const open = worker || opening?.worker; worker = null; opening = null;
		try { open?.terminate(); } catch (_) {}
	}
	const closed = () => new Error('The text reader was closed');
	function live(reader) { if (reader !== worker) throw closed(); }
	function open() {
		if (worker) return Promise.resolve(worker);
		if (opening) return opening.promise;
		const ticket = opening = {worker: null, promise: null};
		ticket.promise = (async () => {
			const every = later.whole, bytes = await provider.bytes(), behind = every ? await later.bytes() : {};
			if (opening !== ticket) throw closed();
			const next = ticket.worker = openWorker();
			const own = value => value.slice().buffer, wasm = own(bytes.wasm), readers = {};
			for (const name of ['detector', 'recogniser', 'cyrillic']) readers[name] = [own(bytes[name])];
			if (behind.larger) readers.larger = ['larger', 'latin', 'japanese', 'chinese'].filter(name => behind[name]).map(name => own(behind[name]));
			if (behind.korean) readers.korean = [own(behind.korean)];
			await next.post({type: 'open', wasm, readers, reading: {...OCR_READING}, lexicon: OCR_LEXICON}, [wasm, ...Object.values(readers).flat()]);
			if (opening !== ticket) throw closed();
			worker = next; opening = null; whole = every;
			return next;
		})().catch(error => {
			try { ticket.worker?.terminate(); } catch (_) {}
			if (opening === ticket) opening = null;
			throw error;
		});
		return ticket.promise;
	}
	async function read(rgba, width, height, userWords, tell = false) {
		if (provider.status !== 'ready') throw new Error('The text reader is not installed');
		const picture = {type: 'read', width, height, rgba: rgba.buffer.byteLength === rgba.byteLength ? rgba.buffer : rgba.slice().buffer, ...(userWords?.length ? {userWords} : {}), ...(tell ? {tell} : {})};
		for (;;) {
			if (worker && !whole && later.whole) close();
			const reader = await open();
			live(reader);
			try {
				const {lines, ms, boxes, unfinished} = await reader.post(picture);
				live(reader);
				if (unfinished && !whole && later.whole) continue;
				return {lines, ms, boxes, width, height, ...(unfinished && !whole ? {unfinished} : {})};
			} catch (error) { if (worker === reader) close(); throw error; }
		}
	}
	return {read, close};
}
