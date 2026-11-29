// @bun
// src/tui/app.tsx
import { createElement as _$createElement5, setProp as _$setProp5, insert as _$insert5, effect as _$effect5, mergeProps as _$mergeProps, createComponent as _$createComponent4, memo as _$memo5, insertNode as _$insertNode4, createTextNode as _$createTextNode4, use as _$use2 } from "@opentui/solid";
import { Plugin } from "@opencode/plugin/tui";
import { TextAttributes as TextAttributes5 } from "@opentui/core";
import { useTerminalDimensions as useTerminalDimensions2 } from "@opentui/solid";
import { createMemo as createMemo3, createSignal as createSignal4, createEffect as createEffect2, onCleanup as onCleanup3, Show as Show4, ErrorBoundary } from "solid-js";

// node_modules/ansi-regex/index.js
function ansiRegex({ onlyFirst = false } = {}) {
  const ST = "(?:\\u0007|\\u001B\\u005C|\\u009C)";
  const osc = `(?:(?:\\u001B\\]|\\u009D)[^\\u0007\\u001B\\u009C\\u009D]*${ST})`;
  const csi = "[\\u001B\\u009B][[\\]()#;?]*(?:\\d{1,4}(?:[;:]\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]";
  const pattern = `${osc}|${csi}`;
  return new RegExp(pattern, onlyFirst ? undefined : "g");
}

// node_modules/strip-ansi/index.js
var regex = ansiRegex();
function stripAnsi(string) {
  if (typeof string !== "string") {
    throw new TypeError(`Expected a \`string\`, got \`${typeof string}\``);
  }
  return string.replace(regex, "");
}

// node_modules/get-east-asian-width/lookup-data.js
var ambiguousMinimalCodePoint = 161;
var ambiguousMaximumCodePoint = 1114109;
var ambiguousRanges = [161, 161, 164, 164, 167, 168, 170, 170, 173, 174, 176, 180, 182, 186, 188, 191, 198, 198, 208, 208, 215, 216, 222, 225, 230, 230, 232, 234, 236, 237, 240, 240, 242, 243, 247, 250, 252, 252, 254, 254, 257, 257, 273, 273, 275, 275, 283, 283, 294, 295, 299, 299, 305, 307, 312, 312, 319, 322, 324, 324, 328, 331, 333, 333, 338, 339, 358, 359, 363, 363, 462, 462, 464, 464, 466, 466, 468, 468, 470, 470, 472, 472, 474, 474, 476, 476, 593, 593, 609, 609, 708, 708, 711, 711, 713, 715, 717, 717, 720, 720, 728, 731, 733, 733, 735, 735, 768, 879, 913, 929, 931, 937, 945, 961, 963, 969, 1025, 1025, 1040, 1103, 1105, 1105, 8208, 8208, 8211, 8214, 8216, 8217, 8220, 8221, 8224, 8226, 8228, 8231, 8240, 8240, 8242, 8243, 8245, 8245, 8251, 8251, 8254, 8254, 8308, 8308, 8319, 8319, 8321, 8324, 8364, 8364, 8451, 8451, 8453, 8453, 8457, 8457, 8467, 8467, 8470, 8470, 8481, 8482, 8486, 8486, 8491, 8491, 8531, 8532, 8539, 8542, 8544, 8555, 8560, 8569, 8585, 8585, 8592, 8601, 8632, 8633, 8658, 8658, 8660, 8660, 8679, 8679, 8704, 8704, 8706, 8707, 8711, 8712, 8715, 8715, 8719, 8719, 8721, 8721, 8725, 8725, 8730, 8730, 8733, 8736, 8739, 8739, 8741, 8741, 8743, 8748, 8750, 8750, 8756, 8759, 8764, 8765, 8776, 8776, 8780, 8780, 8786, 8786, 8800, 8801, 8804, 8807, 8810, 8811, 8814, 8815, 8834, 8835, 8838, 8839, 8853, 8853, 8857, 8857, 8869, 8869, 8895, 8895, 8978, 8978, 9312, 9449, 9451, 9547, 9552, 9587, 9600, 9615, 9618, 9621, 9632, 9633, 9635, 9641, 9650, 9651, 9654, 9655, 9660, 9661, 9664, 9665, 9670, 9672, 9675, 9675, 9678, 9681, 9698, 9701, 9711, 9711, 9733, 9734, 9737, 9737, 9742, 9743, 9756, 9756, 9758, 9758, 9792, 9792, 9794, 9794, 9824, 9825, 9827, 9829, 9831, 9834, 9836, 9837, 9839, 9839, 9886, 9887, 9919, 9919, 9926, 9933, 9935, 9939, 9941, 9953, 9955, 9955, 9960, 9961, 9963, 9969, 9972, 9972, 9974, 9977, 9979, 9980, 9982, 9983, 10045, 10045, 10102, 10111, 11094, 11097, 12872, 12879, 57344, 63743, 65024, 65039, 65533, 65533, 127232, 127242, 127248, 127277, 127280, 127337, 127344, 127373, 127375, 127376, 127387, 127404, 917760, 917999, 983040, 1048573, 1048576, 1114109];
var fullwidthMinimalCodePoint = 12288;
var fullwidthMaximumCodePoint = 65510;
var fullwidthRanges = [12288, 12288, 65281, 65376, 65504, 65510];
var wideMinimalCodePoint = 4352;
var wideMaximumCodePoint = 262141;
var wideRanges = [4352, 4447, 8986, 8987, 9001, 9002, 9193, 9196, 9200, 9200, 9203, 9203, 9725, 9726, 9748, 9749, 9776, 9783, 9800, 9811, 9855, 9855, 9866, 9871, 9875, 9875, 9889, 9889, 9898, 9899, 9917, 9918, 9924, 9925, 9934, 9934, 9940, 9940, 9962, 9962, 9970, 9971, 9973, 9973, 9978, 9978, 9981, 9981, 9989, 9989, 9994, 9995, 10024, 10024, 10060, 10060, 10062, 10062, 10067, 10069, 10071, 10071, 10133, 10135, 10160, 10160, 10175, 10175, 11035, 11036, 11088, 11088, 11093, 11093, 11904, 11929, 11931, 12019, 12032, 12245, 12272, 12287, 12289, 12350, 12353, 12438, 12441, 12543, 12549, 12591, 12593, 12686, 12688, 12773, 12783, 12830, 12832, 12871, 12880, 42124, 42128, 42182, 43360, 43388, 44032, 55203, 63744, 64255, 65040, 65049, 65072, 65106, 65108, 65126, 65128, 65131, 94176, 94180, 94192, 94198, 94208, 101594, 101631, 101664, 101760, 101874, 101888, 102801, 102816, 102866, 110576, 110579, 110581, 110587, 110589, 110590, 110592, 110888, 110898, 110898, 110928, 110930, 110933, 110933, 110948, 110952, 110960, 111355, 119552, 119638, 119648, 119670, 126980, 126980, 127183, 127183, 127374, 127374, 127377, 127386, 127406, 127406, 127488, 127490, 127504, 127547, 127552, 127560, 127568, 127569, 127584, 127589, 127744, 127776, 127789, 127797, 127799, 127868, 127870, 127891, 127904, 127946, 127951, 127955, 127968, 127984, 127988, 127988, 127992, 128062, 128064, 128064, 128066, 128252, 128255, 128317, 128331, 128334, 128336, 128359, 128378, 128378, 128405, 128406, 128420, 128420, 128507, 128591, 128640, 128709, 128716, 128716, 128720, 128722, 128725, 128729, 128732, 128735, 128747, 128748, 128756, 128764, 128986, 128986, 128992, 129003, 129008, 129008, 129292, 129338, 129340, 129349, 129351, 129535, 129648, 129660, 129664, 129734, 129736, 129736, 129740, 129757, 129759, 129771, 129775, 129786, 131072, 196605, 196608, 262141];

// node_modules/get-east-asian-width/utilities.js
var isInRange = (ranges, codePoint) => {
  let low = 0;
  let high = Math.floor(ranges.length / 2) - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const i = mid * 2;
    if (codePoint < ranges[i]) {
      high = mid - 1;
    } else if (codePoint > ranges[i + 1]) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
};

// node_modules/get-east-asian-width/lookup.js
var commonCjkCodePoint = 19968;
var [wideFastPathStart, wideFastPathEnd] = /* @__PURE__ */ findWideFastPathRange(wideRanges);
function findWideFastPathRange(ranges) {
  let fastPathStart = ranges[0];
  let fastPathEnd = ranges[1];
  for (let index = 0;index < ranges.length; index += 2) {
    const start = ranges[index];
    const end = ranges[index + 1];
    if (commonCjkCodePoint >= start && commonCjkCodePoint <= end) {
      return [start, end];
    }
    if (end - start > fastPathEnd - fastPathStart) {
      fastPathStart = start;
      fastPathEnd = end;
    }
  }
  return [fastPathStart, fastPathEnd];
}
var isAmbiguous = (codePoint) => {
  if (codePoint < ambiguousMinimalCodePoint || codePoint > ambiguousMaximumCodePoint) {
    return false;
  }
  return isInRange(ambiguousRanges, codePoint);
};
var isFullwidth = (codePoint) => {
  if (codePoint < fullwidthMinimalCodePoint || codePoint > fullwidthMaximumCodePoint) {
    return false;
  }
  return isInRange(fullwidthRanges, codePoint);
};
var isWide = (codePoint) => {
  if (codePoint >= wideFastPathStart && codePoint <= wideFastPathEnd) {
    return true;
  }
  if (codePoint < wideMinimalCodePoint || codePoint > wideMaximumCodePoint) {
    return false;
  }
  return isInRange(wideRanges, codePoint);
};

// node_modules/get-east-asian-width/index.js
function validate(codePoint) {
  if (!Number.isSafeInteger(codePoint)) {
    throw new TypeError(`Expected a code point, got \`${typeof codePoint}\`.`);
  }
}
function eastAsianWidth(codePoint, { ambiguousAsWide = false } = {}) {
  validate(codePoint);
  if (isFullwidth(codePoint) || isWide(codePoint) || ambiguousAsWide && isAmbiguous(codePoint)) {
    return 2;
  }
  return 1;
}

// node_modules/emoji-regex/index.mjs
var emoji_regex_default = () => {
  return /[#*0-9]\uFE0F?\u20E3|[\xA9\xAE\u203C\u2049\u2122\u2139\u2194-\u2199\u21A9\u21AA\u231A\u231B\u2328\u23CF\u23ED-\u23EF\u23F1\u23F2\u23F8-\u23FA\u24C2\u25AA\u25AB\u25B6\u25C0\u25FB\u25FC\u25FE\u2600-\u2604\u260E\u2611\u2614\u2615\u2618\u2620\u2622\u2623\u2626\u262A\u262E\u262F\u2638-\u263A\u2640\u2642\u2648-\u2653\u265F\u2660\u2663\u2665\u2666\u2668\u267B\u267E\u267F\u2692\u2694-\u2697\u2699\u269B\u269C\u26A0\u26A7\u26AA\u26B0\u26B1\u26BD\u26BE\u26C4\u26C8\u26CF\u26D1\u26E9\u26F0-\u26F5\u26F7\u26F8\u26FA\u2702\u2708\u2709\u270F\u2712\u2714\u2716\u271D\u2721\u2733\u2734\u2744\u2747\u2757\u2763\u27A1\u2934\u2935\u2B05-\u2B07\u2B1B\u2B1C\u2B55\u3030\u303D\u3297\u3299]\uFE0F?|[\u261D\u270C\u270D](?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?|[\u270A\u270B](?:\uD83C[\uDFFB-\uDFFF])?|[\u23E9-\u23EC\u23F0\u23F3\u25FD\u2693\u26A1\u26AB\u26C5\u26CE\u26D4\u26EA\u26FD\u2705\u2728\u274C\u274E\u2753-\u2755\u2795-\u2797\u27B0\u27BF\u2B50]|\u26D3\uFE0F?(?:\u200D\uD83D\uDCA5)?|\u26F9(?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?(?:\u200D[\u2640\u2642]\uFE0F?)?|\u2764\uFE0F?(?:\u200D(?:\uD83D\uDD25|\uD83E\uDE79))?|\uD83C(?:[\uDC04\uDD70\uDD71\uDD7E\uDD7F\uDE02\uDE37\uDF21\uDF24-\uDF2C\uDF36\uDF7D\uDF96\uDF97\uDF99-\uDF9B\uDF9E\uDF9F\uDFCD\uDFCE\uDFD4-\uDFDF\uDFF5\uDFF7]\uFE0F?|[\uDF85\uDFC2\uDFC7](?:\uD83C[\uDFFB-\uDFFF])?|[\uDFC4\uDFCA](?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDFCB\uDFCC](?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDCCF\uDD8E\uDD91-\uDD9A\uDE01\uDE1A\uDE2F\uDE32-\uDE36\uDE38-\uDE3A\uDE50\uDE51\uDF00-\uDF20\uDF2D-\uDF35\uDF37-\uDF43\uDF45-\uDF4A\uDF4C-\uDF7C\uDF7E-\uDF84\uDF86-\uDF93\uDFA0-\uDFC1\uDFC5\uDFC6\uDFC8\uDFC9\uDFCF-\uDFD3\uDFE0-\uDFF0\uDFF8-\uDFFF]|\uDDE6\uD83C[\uDDE8-\uDDEC\uDDEE\uDDF1\uDDF2\uDDF4\uDDF6-\uDDFA\uDDFC\uDDFD\uDDFF]|\uDDE7\uD83C[\uDDE6\uDDE7\uDDE9-\uDDEF\uDDF1-\uDDF4\uDDF6-\uDDF9\uDDFB\uDDFC\uDDFE\uDDFF]|\uDDE8\uD83C[\uDDE6\uDDE8\uDDE9\uDDEB-\uDDEE\uDDF0-\uDDF7\uDDFA-\uDDFF]|\uDDE9\uD83C[\uDDEA\uDDEC\uDDEF\uDDF0\uDDF2\uDDF4\uDDFF]|\uDDEA\uD83C[\uDDE6\uDDE8\uDDEA\uDDEC\uDDED\uDDF7-\uDDFA]|\uDDEB\uD83C[\uDDEE-\uDDF0\uDDF2\uDDF4\uDDF7]|\uDDEC\uD83C[\uDDE6\uDDE7\uDDE9-\uDDEE\uDDF1-\uDDF3\uDDF5-\uDDFA\uDDFC\uDDFE]|\uDDED\uD83C[\uDDF0\uDDF2\uDDF3\uDDF7\uDDF9\uDDFA]|\uDDEE\uD83C[\uDDE8-\uDDEA\uDDF1-\uDDF4\uDDF6-\uDDF9]|\uDDEF\uD83C[\uDDEA\uDDF2\uDDF4\uDDF5]|\uDDF0\uD83C[\uDDEA\uDDEC-\uDDEE\uDDF2\uDDF3\uDDF5\uDDF7\uDDFC\uDDFE\uDDFF]|\uDDF1\uD83C[\uDDE6-\uDDE8\uDDEE\uDDF0\uDDF7-\uDDFB\uDDFE]|\uDDF2\uD83C[\uDDE6\uDDE8-\uDDED\uDDF0-\uDDFF]|\uDDF3\uD83C[\uDDE6\uDDE8\uDDEA-\uDDEC\uDDEE\uDDF1\uDDF4\uDDF5\uDDF7\uDDFA\uDDFF]|\uDDF4\uD83C\uDDF2|\uDDF5\uD83C[\uDDE6\uDDEA-\uDDED\uDDF0-\uDDF3\uDDF7-\uDDF9\uDDFC\uDDFE]|\uDDF6\uD83C\uDDE6|\uDDF7\uD83C[\uDDEA\uDDF4\uDDF8\uDDFA\uDDFC]|\uDDF8\uD83C[\uDDE6-\uDDEA\uDDEC-\uDDF4\uDDF7-\uDDF9\uDDFB\uDDFD-\uDDFF]|\uDDF9\uD83C[\uDDE6\uDDE8\uDDE9\uDDEB-\uDDED\uDDEF-\uDDF4\uDDF7\uDDF9\uDDFB\uDDFC\uDDFF]|\uDDFA\uD83C[\uDDE6\uDDEC\uDDF2\uDDF3\uDDF8\uDDFE\uDDFF]|\uDDFB\uD83C[\uDDE6\uDDE8\uDDEA\uDDEC\uDDEE\uDDF3\uDDFA]|\uDDFC\uD83C[\uDDEB\uDDF8]|\uDDFD\uD83C\uDDF0|\uDDFE\uD83C[\uDDEA\uDDF9]|\uDDFF\uD83C[\uDDE6\uDDF2\uDDFC]|\uDF44(?:\u200D\uD83D\uDFEB)?|\uDF4B(?:\u200D\uD83D\uDFE9)?|\uDFC3(?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D(?:[\u2640\u2642]\uFE0F?(?:\u200D\u27A1\uFE0F?)?|\u27A1\uFE0F?))?|\uDFF3\uFE0F?(?:\u200D(?:\u26A7\uFE0F?|\uD83C\uDF08))?|\uDFF4(?:\u200D\u2620\uFE0F?|\uDB40\uDC67\uDB40\uDC62\uDB40(?:\uDC65\uDB40\uDC6E\uDB40\uDC67|\uDC73\uDB40\uDC63\uDB40\uDC74|\uDC77\uDB40\uDC6C\uDB40\uDC73)\uDB40\uDC7F)?)|\uD83D(?:[\uDC3F\uDCFD\uDD49\uDD4A\uDD6F\uDD70\uDD73\uDD76-\uDD79\uDD87\uDD8A-\uDD8D\uDDA5\uDDA8\uDDB1\uDDB2\uDDBC\uDDC2-\uDDC4\uDDD1-\uDDD3\uDDDC-\uDDDE\uDDE1\uDDE3\uDDE8\uDDEF\uDDF3\uDDFA\uDECB\uDECD-\uDECF\uDEE0-\uDEE5\uDEE9\uDEF0\uDEF3]\uFE0F?|[\uDC42\uDC43\uDC46-\uDC50\uDC66\uDC67\uDC6B-\uDC6D\uDC72\uDC74-\uDC76\uDC78\uDC7C\uDC83\uDC85\uDC8F\uDC91\uDCAA\uDD7A\uDD95\uDD96\uDE4C\uDE4F\uDEC0\uDECC](?:\uD83C[\uDFFB-\uDFFF])?|[\uDC6E-\uDC71\uDC73\uDC77\uDC81\uDC82\uDC86\uDC87\uDE45-\uDE47\uDE4B\uDE4D\uDE4E\uDEA3\uDEB4\uDEB5](?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDD74\uDD90](?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?|[\uDC00-\uDC07\uDC09-\uDC14\uDC16-\uDC25\uDC27-\uDC3A\uDC3C-\uDC3E\uDC40\uDC44\uDC45\uDC51-\uDC65\uDC6A\uDC79-\uDC7B\uDC7D-\uDC80\uDC84\uDC88-\uDC8E\uDC90\uDC92-\uDCA9\uDCAB-\uDCFC\uDCFF-\uDD3D\uDD4B-\uDD4E\uDD50-\uDD67\uDDA4\uDDFB-\uDE2D\uDE2F-\uDE34\uDE37-\uDE41\uDE43\uDE44\uDE48-\uDE4A\uDE80-\uDEA2\uDEA4-\uDEB3\uDEB7-\uDEBF\uDEC1-\uDEC5\uDED0-\uDED2\uDED5-\uDED8\uDEDC-\uDEDF\uDEEB\uDEEC\uDEF4-\uDEFC\uDFE0-\uDFEB\uDFF0]|\uDC08(?:\u200D\u2B1B)?|\uDC15(?:\u200D\uD83E\uDDBA)?|\uDC26(?:\u200D(?:\u2B1B|\uD83D\uDD25))?|\uDC3B(?:\u200D\u2744\uFE0F?)?|\uDC41\uFE0F?(?:\u200D\uD83D\uDDE8\uFE0F?)?|\uDC68(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDC68\uDC69]\u200D\uD83D(?:\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?)|[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?)|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]))|\uD83C(?:\uDFFB(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFC-\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFC-\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFC(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFD-\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFD-\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFD(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFE(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFD\uDFFF])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFD\uDFFF]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?|\uDFFF(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?\uDC68\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFE])|\uD83E(?:[\uDD1D\uDEEF]\u200D\uD83D\uDC68\uD83C[\uDFFB-\uDFFE]|[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3])))?))?|\uDC69(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:\uDC8B\u200D\uD83D)?[\uDC68\uDC69]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?|\uDC69\u200D\uD83D(?:\uDC66(?:\u200D\uD83D\uDC66)?|\uDC67(?:\u200D\uD83D[\uDC66\uDC67])?))|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]))|\uD83C(?:\uDFFB(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFC-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFC-\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFC-\uDFFF])))?|\uDFFC(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFD-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB\uDFFD-\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFD-\uDFFF])))?|\uDFFD(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])))?|\uDFFE(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFD\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB-\uDFFD\uDFFF]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFD\uDFFF])))?|\uDFFF(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D\uD83D(?:[\uDC68\uDC69]|\uDC8B\u200D\uD83D[\uDC68\uDC69])\uD83C[\uDFFB-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFE])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3]|\uDD1D\u200D\uD83D[\uDC68\uDC69]\uD83C[\uDFFB-\uDFFE]|\uDEEF\u200D\uD83D\uDC69\uD83C[\uDFFB-\uDFFE])))?))?|\uDD75(?:\uD83C[\uDFFB-\uDFFF]|\uFE0F)?(?:\u200D[\u2640\u2642]\uFE0F?)?|\uDE2E(?:\u200D\uD83D\uDCA8)?|\uDE35(?:\u200D\uD83D\uDCAB)?|\uDE36(?:\u200D\uD83C\uDF2B\uFE0F?)?|\uDE42(?:\u200D[\u2194\u2195]\uFE0F?)?|\uDEB6(?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D(?:[\u2640\u2642]\uFE0F?(?:\u200D\u27A1\uFE0F?)?|\u27A1\uFE0F?))?)|\uD83E(?:[\uDD0C\uDD0F\uDD18-\uDD1F\uDD30-\uDD34\uDD36\uDD77\uDDB5\uDDB6\uDDBB\uDDD2\uDDD3\uDDD5\uDEC3-\uDEC5\uDEF0\uDEF2-\uDEF8](?:\uD83C[\uDFFB-\uDFFF])?|[\uDD26\uDD35\uDD37-\uDD39\uDD3C-\uDD3E\uDDB8\uDDB9\uDDCD\uDDCF\uDDD4\uDDD6-\uDDDD](?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDDDE\uDDDF](?:\u200D[\u2640\u2642]\uFE0F?)?|[\uDD0D\uDD0E\uDD10-\uDD17\uDD20-\uDD25\uDD27-\uDD2F\uDD3A\uDD3F-\uDD45\uDD47-\uDD76\uDD78-\uDDB4\uDDB7\uDDBA\uDDBC-\uDDCC\uDDD0\uDDE0-\uDDFF\uDE70-\uDE7C\uDE80-\uDE8A\uDE8E-\uDEC2\uDEC6\uDEC8\uDECD-\uDEDC\uDEDF-\uDEEA\uDEEF]|\uDDCE(?:\uD83C[\uDFFB-\uDFFF])?(?:\u200D(?:[\u2640\u2642]\uFE0F?(?:\u200D\u27A1\uFE0F?)?|\u27A1\uFE0F?))?|\uDDD1(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1|\uDDD1\u200D\uD83E\uDDD2(?:\u200D\uD83E\uDDD2)?|\uDDD2(?:\u200D\uD83E\uDDD2)?))|\uD83C(?:\uDFFB(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFC-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFC-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFC-\uDFFF])))?|\uDFFC(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB\uDFFD-\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFD-\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFD-\uDFFF])))?|\uDFFD(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])))?|\uDFFE(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB-\uDFFD\uDFFF]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFD\uDFFF])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFD\uDFFF])))?|\uDFFF(?:\u200D(?:[\u2695\u2696\u2708]\uFE0F?|\u2764\uFE0F?\u200D(?:\uD83D\uDC8B\u200D)?\uD83E\uDDD1\uD83C[\uDFFB-\uDFFE]|\uD83C[\uDF3E\uDF73\uDF7C\uDF84\uDF93\uDFA4\uDFA8\uDFEB\uDFED]|\uD83D(?:[\uDCBB\uDCBC\uDD27\uDD2C\uDE80\uDE92]|\uDC30\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFE])|\uD83E(?:[\uDDAF\uDDBC\uDDBD](?:\u200D\u27A1\uFE0F?)?|[\uDDB0-\uDDB3\uDE70]|\uDD1D\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFF]|\uDEEF\u200D\uD83E\uDDD1\uD83C[\uDFFB-\uDFFE])))?))?|\uDEF1(?:\uD83C(?:\uDFFB(?:\u200D\uD83E\uDEF2\uD83C[\uDFFC-\uDFFF])?|\uDFFC(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB\uDFFD-\uDFFF])?|\uDFFD(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB\uDFFC\uDFFE\uDFFF])?|\uDFFE(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB-\uDFFD\uDFFF])?|\uDFFF(?:\u200D\uD83E\uDEF2\uD83C[\uDFFB-\uDFFE])?))?)/g;
};

// node_modules/string-width/index.js
var segmenter = new Intl.Segmenter;
var defaultIgnorableCodePointRegex = /^\p{Default_Ignorable_Code_Point}$/u;
function stringWidth(string, options = {}) {
  if (typeof string !== "string" || string.length === 0) {
    return 0;
  }
  const {
    ambiguousIsNarrow = true,
    countAnsiEscapeCodes = false
  } = options;
  if (!countAnsiEscapeCodes) {
    string = stripAnsi(string);
  }
  if (string.length === 0) {
    return 0;
  }
  let width = 0;
  const eastAsianWidthOptions = { ambiguousAsWide: !ambiguousIsNarrow };
  for (const { segment: character } of segmenter.segment(string)) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 31 || codePoint >= 127 && codePoint <= 159) {
      continue;
    }
    if (codePoint >= 8203 && codePoint <= 8207 || codePoint === 65279) {
      continue;
    }
    if (codePoint >= 768 && codePoint <= 879 || codePoint >= 6832 && codePoint <= 6911 || codePoint >= 7616 && codePoint <= 7679 || codePoint >= 8400 && codePoint <= 8447 || codePoint >= 65056 && codePoint <= 65071) {
      continue;
    }
    if (codePoint >= 55296 && codePoint <= 57343) {
      continue;
    }
    if (codePoint >= 65024 && codePoint <= 65039) {
      continue;
    }
    if (defaultIgnorableCodePointRegex.test(character)) {
      continue;
    }
    if (emoji_regex_default().test(character)) {
      width += 2;
      continue;
    }
    width += eastAsianWidth(codePoint, eastAsianWidthOptions);
  }
  return width;
}

// src/core/types.ts
var PLANNING_SNAPSHOT_PREFIX = "planning-";
var planningSnapshotId = (sessionID) => `${PLANNING_SNAPSHOT_PREFIX}${sessionID}`;
var isPlanningSnapshot = (goal, sessionID) => goal?.id === planningSnapshotId(sessionID);
var LIVE_STATUSES = new Set(["active", "paused"]);
var isLive = (status) => LIVE_STATUSES.has(status);
var VERIFY_CHECK_TYPES = new Set([
  "typecheck",
  "tests",
  "lint",
  "build",
  "smoke",
  "custom",
  "goal-declared"
]);
var VERIFY_EVIDENCE_MODES = new Set(["command", "artifact", "either"]);
var VERIFY_CHECK_SOURCES = new Set(["configured", "legacy", "goal-declared"]);
var VERIFY_RUN_STATES = new Set(["executed", "artifact", "reused", "skipped"]);
var COMPACT_MISS_CAP = 4;
var MAX_LOOP_HISTORY_ENTRIES = 50;
var completedIterationCount = (goal) => (goal.loopHistoryDropped ?? 0) + (goal.loopHistory?.length ?? 0);
var totalVerdictCount = (goal) => (goal.historyDropped ?? 0) + (goal.history?.length ?? 0);
var TERMINAL_RECORD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// src/core/format.ts
var TEXT_MEMO_LIMIT = 4096;
function memoizeBounded(fn, limit) {
  const cache = new Map;
  const memo = (arg) => {
    const hit = cache.get(arg);
    if (hit !== undefined)
      return hit.value;
    const result = fn(arg);
    if (cache.size < limit)
      cache.set(arg, { value: result });
    return result;
  };
  memo.size = () => cache.size;
  memo.clear = () => {
    cache.clear();
  };
  return memo;
}
var nonNegative = (n) => Number.isFinite(n) ? Math.max(0, n) : 0;
var normalizeConditionText = memoizeBounded((value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), TEXT_MEMO_LIMIT);
var cellWidth = memoizeBounded((text) => stringWidth(text), TEXT_MEMO_LIMIT);
var segmenter2 = new Intl.Segmenter("en", { granularity: "grapheme" });
function stripLoneSurrogates(text) {
  let first = -1;
  for (let i = 0;i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 55296 && code <= 57343) {
      first = i;
      break;
    }
  }
  if (first === -1)
    return text;
  let out = text.slice(0, first);
  for (let i = first;i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 55296 && code <= 56319) {
      const next = text.charCodeAt(i + 1);
      if (next >= 56320 && next <= 57343) {
        out += text[i] + text[i + 1];
        i++;
      }
      continue;
    }
    if (code >= 56320 && code <= 57343)
      continue;
    out += text[i];
  }
  return out;
}
function wrapLines(text, width) {
  const max = Math.max(1, Math.floor(width));
  let lines = 1;
  let used = 0;
  for (const word of text.split(" ")) {
    if (word === "")
      continue;
    const w = cellWidth(word);
    const sep = used === 0 ? 0 : 1;
    if (used > 0 && used + sep + w > max) {
      lines += 1;
      used = 0;
    }
    if (w > max) {
      const extra = Math.floor((w - 1) / max);
      lines += extra;
      used = w % max === 0 ? max : w % max;
    } else {
      used += (used === 0 ? 0 : 1) + w;
    }
  }
  return lines;
}
var GOAL_GLYPH = "\u25CE";
var GOAL_GLYPH_ASCII = "*";
var goalGlyph = (ascii = false) => ascii ? GOAL_GLYPH_ASCII : GOAL_GLYPH;
function formatDuration(ms) {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor(total % 3600 / 60);
  const s = total % 60;
  if (h > 0)
    return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0)
    return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}
function formatDurationCoarse(ms) {
  const minutes = Math.floor(nonNegative(ms) / 60000);
  if (minutes < 1)
    return "<1m";
  if (minutes < 60)
    return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}
function formatTokens(n) {
  if (!Number.isFinite(n))
    return "0";
  if (n < 1000)
    return String(Math.round(n));
  const k = (n / 1000).toFixed(n < 1e4 ? 1 : 0);
  if (n < 1e6 && Number(k) < 1000)
    return `${k}k`;
  return `${(n / 1e6).toFixed(2)}M`;
}
function formatCost(usd) {
  if (!Number.isFinite(usd))
    return "$0";
  if (usd <= 0)
    return "$0";
  return usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}
function formatSpend(spend, maxWidth = Number.POSITIVE_INFINITY) {
  const cost = spend.cost > 0 ? formatCost(spend.cost) : undefined;
  const parts = [`${formatTokens(spend.input + spend.cacheRead + spend.cacheWrite)} in`, `${formatTokens(spend.output + spend.reasoning)} out`];
  if (spend.cacheRead > 0)
    parts.push(`${formatTokens(spend.cacheRead)} cached`);
  const join = (tokens) => [...tokens, ...cost ? [cost] : []].join(" \xB7 ");
  if (maxWidth === Number.POSITIVE_INFINITY)
    return join(parts);
  let tokens = parts;
  let out = join(tokens);
  while (tokens.length > 0 && cellWidth(out) > maxWidth) {
    tokens = tokens.slice(0, -1);
    out = join(tokens);
  }
  if (tokens.length === 0)
    return cost ?? parts[0] ?? "";
  return out;
}
var STATUS_LABEL = {
  active: "active",
  paused: "paused",
  achieved: "achieved",
  impossible: "judged impossible",
  cleared: "cleared",
  failed: "failed after an unrecoverable error"
};
var statusLabel = (status) => STATUS_LABEL[status];
var TRUNCATE_CACHE_LIMIT = 4096;
var truncateCache = new Map;
var truncateCacheEntries = 0;
function truncate(text, max, ellipsis = "\u2026") {
  if (max <= 0)
    return "";
  const hit = truncateCache.get(max)?.get(ellipsis)?.get(text);
  if (hit !== undefined)
    return hit;
  const result = truncateUncached(text, max, ellipsis);
  if (truncateCacheEntries < TRUNCATE_CACHE_LIMIT) {
    let byEllipsis = truncateCache.get(max);
    if (!byEllipsis) {
      byEllipsis = new Map;
      truncateCache.set(max, byEllipsis);
    }
    let byText = byEllipsis.get(ellipsis);
    if (!byText) {
      byText = new Map;
      byEllipsis.set(ellipsis, byText);
    }
    byText.set(text, result);
    truncateCacheEntries++;
  }
  return result;
}
function truncateUncached(text, max, ellipsis = "\u2026") {
  if (max <= 0)
    return "";
  const flat = stripLoneSurrogates(text).replace(/\s+/g, " ").trim();
  if (cellWidth(flat) <= max)
    return flat;
  const ellipsisWidth = cellWidth(ellipsis);
  if (ellipsisWidth >= max) {
    let fitted = "";
    let used = 0;
    for (const { segment } of segmenter2.segment(ellipsis)) {
      const w = cellWidth(segment);
      if (used + w > max)
        break;
      fitted += segment;
      used += w;
    }
    return fitted;
  }
  const budget = max - ellipsisWidth;
  let out = "";
  let used = 0;
  for (const { segment } of segmenter2.segment(flat)) {
    const w = cellWidth(segment);
    if (used + w > budget)
      break;
    out += segment;
    used += w;
  }
  return `${out.replace(/\s+$/, "")}${ellipsis}`;
}

// src/core/dossier.ts
import { writeFileSync } from "fs";
import { join } from "path";

// src/core/history.ts
var BAR_CELLS = 18;
var LABEL = 10;
var BAR_FILLED = "\u2588";
var BAR_EMPTY = "\u2591";
var BAR_FILLED_ASCII = "#";
var BAR_EMPTY_ASCII = "-";
function renderBar(done, max, cells = BAR_CELLS, ascii = false) {
  const width = Math.max(1, Math.floor(cells));
  const safeMax = typeof max === "number" && Number.isFinite(max) && max > 0 ? max : 0;
  const safeDone = nonNegative(done);
  const filled = safeMax === 0 || safeDone <= 0 ? 0 : Math.min(width, Math.max(1, Math.round(safeDone / safeMax * width)));
  const filledGlyph = ascii ? BAR_FILLED_ASCII : BAR_FILLED;
  const emptyGlyph = ascii ? BAR_EMPTY_ASCII : BAR_EMPTY;
  return { filled, text: filledGlyph.repeat(filled) + emptyGlyph.repeat(width - filled) };
}
function barCaption(current, max, done) {
  const safeDone = nonNegative(done);
  const v = Number.isFinite(current) && current >= 1 ? Math.floor(current) : 1;
  return typeof max === "number" && Number.isFinite(max) && max > 0 ? `v${v} of at most ${Math.floor(max)} \xB7 ${safeDone} complete` : `v${v} \xB7 ${safeDone} complete`;
}
var VERDICT_MET_ASCII = "+";
var VERDICT_IMPOSSIBLE_ASCII = "!";
var VERDICT_NOT_MET_ASCII = "x";
function verdictGlyph(verdict, ascii = false) {
  switch (verdict) {
    case "met":
      return ascii ? VERDICT_MET_ASCII : "\u2713";
    case "impossible":
      return ascii ? VERDICT_IMPOSSIBLE_ASCII : "\u2298";
    default:
      return ascii ? VERDICT_NOT_MET_ASCII : "\u2717";
  }
}
function verdictEntryGlyph(entry, ascii = false) {
  if (entry.verdict === "met" && entry.toolCalls === 0)
    return ascii ? "." : "\u25CB";
  return verdictGlyph(entry.verdict, ascii);
}
function iterationDurations(entries, setAt) {
  const out = [];
  let previous = setAt;
  for (const entry of entries) {
    const span = Number.isFinite(entry.endedAt) ? entry.endedAt - previous : 0;
    out.push(Math.max(0, span));
    previous = Number.isFinite(entry.endedAt) ? entry.endedAt : previous;
  }
  return out;
}
function trailWindow(history, limit = 24) {
  const total = history.length;
  const shown = limit >= total ? history : history.slice(total - limit);
  return { shown, total };
}
function verdictCounts(history) {
  let met = 0;
  let not_met = 0;
  let impossible = 0;
  for (const entry of history) {
    if (entry.verdict === "met")
      met += 1;
    else if (entry.verdict === "impossible")
      impossible += 1;
    else
      not_met += 1;
  }
  return { met, not_met, impossible, total: history.length };
}
function lastVerdict(history) {
  return history.length === 0 ? undefined : history[history.length - 1];
}
var PIP_FILLED = "\u25CF";
var PIP_EMPTY = "\u25CB";
var PIP_FILLED_ASCII = "#";
var PIP_EMPTY_ASCII = "-";
var PIP_CELLS = 8;
function renderPips(done, max, ascii = false) {
  if (typeof max !== "number" || !Number.isFinite(max))
    return "";
  const cap = Math.floor(max);
  if (cap < 1)
    return "";
  const filled = Math.min(Math.max(0, Math.floor(Number.isFinite(done) ? done : 0)), cap);
  const filledGlyph = ascii ? PIP_FILLED_ASCII : PIP_FILLED;
  const emptyGlyph = ascii ? PIP_EMPTY_ASCII : PIP_EMPTY;
  if (cap <= PIP_CELLS)
    return filledGlyph.repeat(filled) + emptyGlyph.repeat(cap - filled);
  const cells = filled === 0 ? 0 : Math.min(PIP_CELLS, Math.max(1, Math.round(filled / cap * PIP_CELLS)));
  return filledGlyph.repeat(cells) + emptyGlyph.repeat(PIP_CELLS - cells);
}
function paceEstimate(durations, max) {
  if (durations.length === 0)
    return;
  if (typeof max !== "number" || !Number.isFinite(max) || max <= 0)
    return;
  const left = Math.floor(max) - durations.length;
  if (left <= 0)
    return;
  const perIteration = durations.reduce((sum, span) => sum + span, 0) / durations.length;
  return { perIteration, remaining: perIteration * left };
}
function iterationVerdictMix(history, entries, setAt) {
  const counts = entries.map(() => ({ met: 0, not_met: 0, impossible: 0, total: 0 }));
  const ended = entries.map((entry) => entry.endedAt);
  let window = 0;
  const span = entries.length;
  let previous = Number.NEGATIVE_INFINITY;
  let monotone = ended.every((end) => Number.isFinite(end));
  for (const verdict of history) {
    const at = verdict.at;
    if (at < previous) {
      monotone = false;
      break;
    }
    previous = at;
    if (at <= setAt)
      continue;
    while (window < span) {
      const end = ended[window];
      if (end === undefined || at <= end)
        break;
      window += 1;
    }
    if (window >= span)
      break;
    const bucket = counts[window];
    if (!bucket)
      continue;
    if (verdict.verdict === "met")
      bucket.met += 1;
    else if (verdict.verdict === "impossible")
      bucket.impossible += 1;
    else
      bucket.not_met += 1;
    bucket.total += 1;
  }
  const out = monotone ? counts.map((bucket) => bucket.total === 0 ? undefined : bucket) : entries.map((entry, index) => {
    const from = index === 0 ? setAt : entries[index - 1].endedAt;
    const slice = history.filter((verdict) => verdict.at > from && verdict.at <= entry.endedAt);
    return slice.length === 0 ? undefined : verdictCounts(slice);
  });
  return out;
}
function verdictStreak(history) {
  const last = history[history.length - 1];
  if (!last)
    return { verdict: undefined, count: 0 };
  let count = 1;
  for (let index = history.length - 2;index >= 0; index -= 1) {
    if (history[index]?.verdict !== last.verdict)
      break;
    count += 1;
  }
  return { verdict: last.verdict, count };
}
function relativeTime(endedAt, nowMs) {
  const delta = Math.max(0, nowMs - endedAt);
  if (!Number.isFinite(delta))
    return "just now";
  const minutes = Math.floor(delta / 60000);
  if (minutes < 1)
    return "just now";
  if (minutes < 60)
    return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return `${hours}h ${minutes % 60}m ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h ago`;
}
function pauseDiagnostics(stall, retries) {
  const clean = (value) => Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  return `stall ${clean(stall)} \xB7 retries ${clean(retries)}`;
}
function loopTotals(entries, setAt) {
  let turns = 0;
  let tools = 0;
  let lastEnded = 0;
  let spendTotal = 0;
  let spendMeasured = 0;
  for (const entry of entries) {
    turns += Number.isFinite(entry.turns) ? entry.turns : 0;
    tools += Number.isFinite(entry.toolCalls) ? entry.toolCalls : 0;
    const cost = entry.spend?.cost;
    if (cost !== undefined && Number.isFinite(cost) && cost >= 0) {
      spendTotal += cost;
      spendMeasured += 1;
    }
    if (Number.isFinite(entry.endedAt) && entry.endedAt > lastEnded)
      lastEnded = entry.endedAt;
  }
  const spanMs = entries.length === 0 ? 0 : Math.max(0, lastEnded - setAt);
  const base = { iterations: entries.length, turns, tools, spanMs };
  return spendMeasured === 0 ? base : { ...base, spend: { total: spendTotal, measured: spendMeasured } };
}
function localTime(ms) {
  if (!Number.isFinite(ms))
    return "--:--";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime()))
    return "--:--";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
function currentIterationVerdict(history, entries, setAt) {
  const last = entries.length > 0 ? entries[entries.length - 1] : undefined;
  const from = last && Number.isFinite(last.endedAt) ? last.endedAt : setAt;
  if (history.length === 0)
    return;
  const entry = history[history.length - 1];
  return entry.at > from ? entry : undefined;
}
function turnsSinceVerdict(turns, verdictTurn) {
  if (!Number.isFinite(turns) || !Number.isFinite(verdictTurn))
    return 0;
  return Math.max(0, Math.floor(turns) - Math.floor(verdictTurn));
}
function durationShares(durations) {
  const total = durations.reduce((sum, span) => sum + Math.max(0, Number.isFinite(span) ? span : 0), 0);
  if (total <= 0)
    return durations.map(() => 0);
  return durations.map((span) => Math.round(Math.max(0, Number.isFinite(span) ? span : 0) / total * 100));
}
var SPARK_GLYPHS = ["\u2581", "\u2582", "\u2583", "\u2584", "\u2585", "\u2586", "\u2587", "\u2588"];
var SPARK_GLYPHS_ASCII = [".", ":", "-", "=", "+", "*", "#", "@"];
var SPARK_GAP_ASCII = " ";
var SPARK_TRUNC_ASCII = ">";
var SPARK_MAX_CELLS = 16;
function contextSparkline(entries, ascii = false) {
  const estimates = entries.map((entry) => typeof entry.contextTokens === "number" && Number.isFinite(entry.contextTokens) && entry.contextTokens >= 0 ? entry.contextTokens : undefined);
  const present = estimates.filter((value) => value !== undefined);
  if (present.length === 0)
    return;
  const peak = Math.max(...present);
  let latest = 0;
  for (let index = estimates.length - 1;index >= 0; index -= 1) {
    const value = estimates[index];
    if (value !== undefined) {
      latest = value;
      break;
    }
  }
  const window = estimates.slice(-SPARK_MAX_CELLS);
  const truncated = window.length < estimates.length;
  const ramp = ascii ? SPARK_GLYPHS_ASCII : SPARK_GLYPHS;
  const gap = ascii ? SPARK_GAP_ASCII : "\xB7";
  const truncatedMarker = ascii ? SPARK_TRUNC_ASCII : "\u2026";
  const bars = window.map((value) => {
    if (value === undefined)
      return gap;
    if (peak === 0)
      return ramp[0];
    return ramp[Math.min(7, Math.floor(value / peak * 8))];
  }).join("");
  return { bars: (truncated ? truncatedMarker : "") + bars, peak, latest, shown: present.length, truncated };
}
var CONTEXT_BAR_CELLS = 16;
var CONTEXT_HOT_RATIO = 0.8;
function contextMeter(size, capacity, cells = CONTEXT_BAR_CELLS, ascii = false) {
  const safeSize = nonNegative(size);
  const width = Math.max(1, Math.floor(cells));
  const hasCapacity = typeof capacity === "number" && Number.isFinite(capacity) && capacity > 0;
  const filledGlyph = ascii ? BAR_FILLED_ASCII : BAR_FILLED;
  const emptyGlyph = ascii ? BAR_EMPTY_ASCII : BAR_EMPTY;
  if (!hasCapacity)
    return { filled: 0, text: emptyGlyph.repeat(width), pct: undefined, hot: false, over: false };
  const ratio = safeSize / capacity;
  const pct = Math.round(ratio * 100);
  const filled = Math.min(width, Math.max(0, Math.round(ratio * width)));
  return {
    filled,
    text: filledGlyph.repeat(filled) + emptyGlyph.repeat(width - filled),
    pct,
    hot: ratio >= CONTEXT_HOT_RATIO,
    over: ratio >= 1
  };
}

// src/core/dossier.ts
var GAP = "\u2014";
var recordStatusCell = (status, positive, negative) => status === positive ? "yes" : status === negative ? "no" : "unknown";
var iterationList = (iterations) => iterations.map((v) => `v${v}`).join(", ");
var conditionCellOf = (condition) => {
  const flat = (condition ?? "").replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}\u2026` : flat || GAP;
};
var isoOf = (ms) => {
  if (!Number.isFinite(ms))
    return GAP;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? GAP : date.toISOString();
};
var stampOf = (ms) => {
  const date = new Date(Number.isFinite(ms) ? ms : 0);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
};
var pad2 = (n) => String(n).padStart(2, "0");
var fileStampOf = (ms) => {
  const date = new Date(Number.isFinite(ms) ? ms : 0);
  const valid = Number.isFinite(date.getTime()) ? date : new Date(0);
  return `${valid.getUTCFullYear()}${pad2(valid.getUTCMonth() + 1)}${pad2(valid.getUTCDate())}` + `-${pad2(valid.getUTCHours())}${pad2(valid.getUTCMinutes())}${pad2(valid.getUTCSeconds())}`;
};
var artifactName = (stem, nowMs, attempt = 0) => {
  const suffix = attempt > 0 ? `-${attempt + 1}` : "";
  return `goal-${stem}-${fileStampOf(nowMs)}${suffix}.md`;
};
function uniquePath(targetDir, name, content, label, maxAttempts) {
  for (let attempt = 0;attempt < maxAttempts; attempt++) {
    const path = join(targetDir, name(attempt));
    try {
      writeFileSync(path, content, { encoding: "utf8", flag: "wx" });
      return { path, attempts: attempt + 1 };
    } catch (error) {
      if (error?.code === "EEXIST")
        continue;
      throw error;
    }
  }
  throw new Error(`no free ${label} filename after ${maxAttempts} attempts in ${targetDir}`);
}
var shortSha = (sha) => {
  if (!sha)
    return GAP;
  const flat = sha.trim();
  if (flat.length === 0)
    return GAP;
  return flat.length > 7 ? flat.slice(0, 7) : flat;
};
var longestBacktickRun = (text, min) => {
  let longest = min;
  for (const run of text.match(/`+/g) ?? [])
    longest = Math.max(longest, run.length);
  return longest;
};
var inlineCode = (text) => {
  const longest = longestBacktickRun(text, 0);
  if (longest === 0)
    return `\`${text}\``;
  const fence = "`".repeat(longest + 1);
  return `${fence} ${text} ${fence}`;
};
var fenceRun = (line) => {
  const match = /^\s*(`{3,})\s*$/.exec(line);
  return match ? match[1].length : undefined;
};
var fenceBlock = (text) => {
  const fence = "`".repeat(longestBacktickRun(text, 2) + 1);
  const body = text.replace(/\r\n?/g, `
`).replace(/\n+$/, "").split(`
`);
  return [fence, ...body, fence];
};
var quote = (text) => {
  const lines = text.replace(/\r\n?/g, `
`).split(`
`);
  return lines.map((line) => line.trim().length === 0 ? ">" : `> ${line}`);
};
var spendCell = (spend) => spend && Number.isFinite(spend.cost) && spend.cost > 0 ? formatCost(spend.cost) : GAP;
var iterationLines = (entry, spanMs) => {
  const lines = [
    `### Iteration v${entry.version} \u2014 met`,
    "",
    `- Ended: ${isoOf(entry.endedAt)}${spanMs > 0 ? ` (wall span ${formatDuration(spanMs)})` : ""}`,
    `- Turns: ${entry.turns} \xB7 Tool calls: ${entry.toolCalls ?? GAP}`,
    `- Commit: ${shortSha(entry.sha)}`,
    `- Context at arm: ${entry.contextTokens !== undefined && Number.isFinite(entry.contextTokens) ? `~${formatTokens(entry.contextTokens)} tokens` : GAP}`,
    `- Spend: ${entry.spend ? formatSpend(entry.spend) : GAP}`
  ];
  lines.push(`- Summary:`, "", ...quote(entry.summary), "");
  lines.push(`- Evaluator reason:`, "", ...quote(entry.reason));
  return lines;
};
var verifyCell = (entry) => {
  const m = entry.verification;
  if (m) {
    const req = m.checks.filter((c) => c.required);
    const pass = req.filter((c) => c.pass && c.scoped).length;
    const label = `${pass}/${req.length} ${m.pass ? "pass" : "fail"}`;
    const extras = [];
    if (m.timing?.reused)
      extras.push(`reused ${m.timing.reused}`);
    if (m.timing?.parallel)
      extras.push(`parallel x${m.timing.concurrency}`);
    const suffix = extras.length ? `, ${extras.join(", ")}` : "";
    return m.broadGoal ? `${label} (broad${suffix})` : `${label}${suffix ? ` (${extras.join(", ")})` : ""}`;
  }
  const verify = entry.verify;
  if (!verify)
    return GAP;
  if (verify.timedOut)
    return "timeout";
  if (verify.code === null)
    return "error";
  return `exit ${verify.code}`;
};
var matrixCheckLine = (check) => {
  const result = !check.scoped && check.required ? "unscoped" : check.pass ? "pass" : check.skipped ? "skipped" : check.timedOut ? "timeout" : check.code === null ? "error/unavailable" : `exit ${check.code}`;
  const bits = [
    check.id,
    check.type,
    check.required ? "required" : "optional",
    `source=${check.source ?? "configured"}`,
    `mode=${check.executionMode ?? check.runState ?? check.evidenceMode ?? "command"}`,
    result
  ];
  if (check.label)
    bits.push(`label=${check.label}`);
  if (check.reused)
    bits.push("reused");
  if (check.parallel)
    bits.push(`parallel${check.concurrency ? `@${check.concurrency}` : ""}`);
  if (typeof check.durationMs === "number")
    bits.push(`${check.durationMs}ms`);
  return bits.join(" \xB7 ");
};
var verdictTable = (history) => {
  const lines = [
    "| turn | verdict | tools | commit | spend | verify |",
    "| ---: | --- | ---: | --- | --- | --- |"
  ];
  for (const entry of history) {
    const tools = entry.toolCalls ?? GAP;
    lines.push(`| ${entry.turn} | ${entry.verdict} | ${tools} | ${shortSha(entry.sha)} | ${spendCell(entry.spend)} | ${verifyCell(entry)} |`);
  }
  return lines;
};
var verdictProse = (history) => {
  const lines = [];
  for (const entry of history) {
    const bits = [`turn ${entry.turn}`, entry.verdict, isoOf(entry.at)];
    if (entry.toolCalls !== undefined)
      bits.push(`${entry.toolCalls} tool${entry.toolCalls === 1 ? "" : "s"}`);
    if (entry.sha)
      bits.push(shortSha(entry.sha));
    if (entry.verification) {
      const req = entry.verification.checks.filter((c) => c.required).length;
      const t = entry.verification.timing;
      const timing = t ? `, ${t.totalMs}ms${t.parallel ? ` parallel x${t.concurrency}` : ""}${t.reused ? ` reused ${t.reused}` : ""}` : "";
      bits.push(`matrix ${entry.verification.profile}${entry.verification.broadGoal ? "/broad" : ""} ${entry.verification.pass ? "pass" : "fail"} (${req} required${timing})`);
    } else if (entry.verify) {
      const v = entry.verify;
      const state = v.timedOut ? "timeout" : v.code === null ? "error" : `exit ${v.code}`;
      bits.push(`verify ${state} ${inlineCode(v.command)}`);
    }
    lines.push(`- ${bits.join(" \xB7 ")}`);
    lines.push(...quote(entry.reason));
    if (entry.verification) {
      const m = entry.verification;
      lines.push(...quote(`verification matrix checks (profile=${m.profile}, broad=${m.broadGoal}, deterministic coverage enforced):`));
      if (m.coverageReasons?.length)
        lines.push(...quote(`coverage reasons: ${m.coverageReasons.join("; ")}`));
      if (m.timing)
        lines.push(...quote(`timing: total ${m.timing.totalMs}ms, concurrency ${m.timing.concurrency}, executed ${m.timing.executed}, reused ${m.timing.reused}, skipped ${m.timing.skipped}, parallel ${m.timing.parallel}`));
      for (const check of m.checks) {
        lines.push(...quote(`- ${matrixCheckLine(check)} cmd=${check.command}`));
        if (check.scopeDecision)
          lines.push(...quote(`  scope decision: ${check.scopeDecision}`));
        if (check.artifactPatterns?.length)
          lines.push(...quote(`  artifact patterns: ${check.artifactPatterns.join(" || ")}`));
        if (check.artifactMatched?.length)
          lines.push(...quote(`  artifact matched: ${check.artifactMatched.join(" || ")}`));
        if (check.artifactMissing?.length)
          lines.push(...quote(`  artifact missing: ${check.artifactMissing.join(" || ")}`));
        if (check.reason)
          lines.push(...quote(`  reason: ${check.reason}`));
        if (check.nextAction && !check.pass)
          lines.push(...quote(`  next action: ${check.nextAction}`));
        if (check.tail)
          lines.push(...quote(`  evidence/output tail:
${check.tail}`));
      }
      if (m.missing.length)
        lines.push(...quote(`missing/unscoped/failed required checks: ${m.missing.join(", ")}`));
      if (m.malformedGoalChecks?.length)
        lines.push(...quote(`malformed goal-declared directives ignored (never executed): ${m.malformedGoalChecks.map((x) => `${x.raw} (${x.reason})`).join("; ")}`));
    } else if (entry.verify?.tail) {
      lines.push(...quote(`verify output tail:
${entry.verify.tail}`));
    }
  }
  return lines;
};
var reanchorLines = (goal) => {
  const count = goal.reanchorCount;
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) {
    return ["No post-compaction re-anchors on this record. (The record keeps only the count; a re-anchor re-states the objective through the system prompt after a boundary compaction so the loop does not drift.)"];
  }
  return [
    `- Re-anchors armed: ${count}`,
    "- What is recorded: the count alone. Which turns were re-anchored and what the re-anchored prompt said are not logged anywhere; nothing here was re-verified."
  ];
};
var boundaryCompactLines = (goal, nowMs) => {
  const compact = goal.loopCompact;
  if (!compact) {
    return [
      "No boundary-compaction request on this record. (The record keeps only the latest request; earlier ones are not logged anywhere.)"
    ];
  }
  const lines = [
    `- Latest request: ${isoOf(compact.requestedAt)} for iteration ${compact.iteration} (${formatDuration(Math.max(0, nowMs - compact.requestedAt))} ago)`,
    `- Context at request: ${compact.estimatedTokens !== undefined && Number.isFinite(compact.estimatedTokens) ? `~${formatTokens(compact.estimatedTokens)} tokens` : "unknown (unestimable arm)"}`
  ];
  if (compact.landedAt) {
    lines.push(`- Outcome: landed at ${isoOf(compact.landedAt)} (${formatDuration(Math.max(0, nowMs - compact.landedAt))} ago)`);
  } else {
    lines.push(`- Outcome: pending \xB7 miss ${compact.misses}/${COMPACT_MISS_CAP}`);
  }
  if (compact.unmeasurableTicks !== undefined && compact.unmeasurableTicks > 0)
    lines.push(`- Unestimable arms in a row: ${compact.unmeasurableTicks} (never a miss; a landing cannot be ruled out)`);
  if (compact.stalenessUnknown)
    lines.push(`- Landing unresolvable: repeated unmeasurable arms; this request is never suspended.`);
  if (compact.unwillingWarned)
    lines.push(`- Host-unwilling warning fired: two measurable arms without a landing.`);
  return lines;
};
var verifyLines = (goal) => {
  const matrix = goal.lastVerification;
  if (matrix) {
    const req = matrix.checks.filter((c) => c.required);
    const passed = req.filter((c) => c.pass && c.scoped).length;
    const lines = [
      `- Matrix profile: ${matrix.profile}${matrix.broadGoal ? " (broad goal)" : ""}`,
      `- Result: ${matrix.pass ? "pass" : "fail"} \xB7 ${passed}/${req.length} required checks satisfied \xB7 ${isoOf(matrix.at)}`
    ];
    if (matrix.timing)
      lines.push(`- Timing: total ${matrix.timing.totalMs}ms, concurrency ${matrix.timing.concurrency}, executed ${matrix.timing.executed}, reused ${matrix.timing.reused}, skipped ${matrix.timing.skipped}, parallel ${matrix.timing.parallel}`);
    if (matrix.coverageReasons?.length)
      lines.push(`- Coverage reasons: ${matrix.coverageReasons.join("; ")}`);
    if (matrix.missing.length)
      lines.push(`- Missing/unscoped/failed required checks: ${matrix.missing.join(", ")}`);
    if (matrix.malformedGoalChecks?.length)
      lines.push(`- Malformed goal-declared directives ignored (never executed): ${matrix.malformedGoalChecks.map((x) => `${x.raw} (${x.reason})`).join("; ")}`);
    lines.push("- Checks:");
    for (const check of matrix.checks) {
      lines.push(`  - ${matrixCheckLine(check)} cmd=${inlineCode(check.command)}`);
      if (check.scopeDecision)
        lines.push(`    - scope decision: ${check.scopeDecision}`);
      if (check.artifactPatterns?.length)
        lines.push(`    - artifact patterns: ${check.artifactPatterns.join(" || ")}`);
      if (check.artifactMatched?.length)
        lines.push(`    - artifact matched: ${check.artifactMatched.join(" || ")}`);
      if (check.artifactMissing?.length)
        lines.push(`    - artifact missing: ${check.artifactMissing.join(" || ")}`);
      if (check.reason)
        lines.push(`    - reason: ${check.reason}`);
      if (check.nextAction && !check.pass)
        lines.push(`    - next action: ${check.nextAction}`);
      if (check.tail) {
        lines.push("    - evidence/output tail:");
        lines.push(...fenceBlock(check.tail).map((l) => `      ${l}`));
      }
    }
    return lines;
  }
  const verify = goal.lastVerify;
  if (!verify) {
    return [
      "No verify gate result on this record. (The gate runs only after a `met` verdict, and only when verification is configured.)"
    ];
  }
  const result = verify.timedOut ? "timed out" : verify.code === null ? "no exit code (spawn error or timeout)" : `exit ${verify.code}`;
  const lines = [`- Command: ${inlineCode(verify.command)}`, `- Result: ${result} \xB7 ${isoOf(verify.at)}`];
  if (verify.tail) {
    lines.push("- Output tail:", "");
    lines.push(...fenceBlock(verify.tail));
  } else {
    lines.push("- Output tail: (none \u2014 the command produced no output)");
  }
  return lines;
};
function dossierHead(goal, isLoop, generatedAt) {
  const lines = [];
  lines.push(isLoop ? "# Goal loop dossier" : "# Goal dossier");
  lines.push("");
  lines.push(`_Generated ${generatedAt} from the goal-loop plugin's record. Everything below is the record's own bookkeeping; a measurement it does not carry renders as ${GAP}, never estimated. The session id is omitted on purpose._`);
  lines.push("");
  lines.push(isLoop ? "## Objective" : "## Condition");
  lines.push("");
  lines.push(...quote(isLoop ? goal.loopObjective ?? goal.condition : goal.condition));
  lines.push("");
  lines.push("## Status");
  lines.push("");
  const statusBits = [statusLabel(goal.status)];
  if (goal.pauseCause)
    statusBits.push(`paused: ${goal.pauseCause}`);
  if (goal.failureLabel)
    statusBits.push(`failure: ${goal.failureLabel}`);
  lines.push(`- Status: ${statusBits.join(" \xB7 ")}`);
  lines.push(`- Set: ${isoOf(goal.setAt)} \xB7 ${goal.endedAt ? `Ended: ${isoOf(goal.endedAt)} \xB7 ` : ""}Elapsed: ${formatDuration(Math.max(0, goal.elapsedMs))}`);
  const turnsBits = [`${goal.turns} turn${goal.turns === 1 ? "" : "s"} evaluated`];
  if (goal.stall > 0)
    turnsBits.push(`stall ${goal.stall}`);
  if (goal.retries > 0)
    turnsBits.push(`retries ${goal.retries}`);
  lines.push(`- ${turnsBits.join(" \xB7 ")}`);
  if (goal.contextSize !== undefined && Number.isFinite(goal.contextSize)) {
    const threshold = goal.compactAtTokens !== undefined && goal.compactAtTokens > 0 ? ` of ~${formatTokens(goal.compactAtTokens)} auto-compact threshold` : "";
    lines.push(`- Context (est.): ~${formatTokens(goal.contextSize)} tokens${threshold}`);
  }
  if (goal.spend)
    lines.push(`- Spend (this goal): ${formatSpend(goal.spend)}`);
  if (isLoop) {
    const iteration = goal.loopIteration ?? 1;
    const max = goal.loopMaxLoops !== undefined && goal.loopMaxLoops > 0 ? ` of at most ${goal.loopMaxLoops}` : "";
    lines.push(`- Iteration: ${iteration}${max}`);
    if (goal.loopNotProgress !== undefined && goal.loopNotProgress > 0)
      lines.push(`- Consecutive zero-tool iterations: ${goal.loopNotProgress}`);
  }
  if (goal.reason) {
    lines.push(`- Reason:`);
    lines.push(...quote(goal.reason));
  }
  lines.push("");
  return lines;
}
function dossierIterations(goal, isLoop) {
  const lines = [];
  const entries = goal.loopHistory ?? [];
  const dropped = goal.loopHistoryDropped ?? 0;
  if (isLoop || entries.length > 0) {
    lines.push(dropped > 0 ? `## Completed iterations (${entries.length} most recent of ${entries.length + dropped})` : `## Completed iterations (${entries.length})`);
    if (dropped > 0)
      lines.push(`_${dropped} earlier iteration record${dropped === 1 ? "" : "s"} dropped by the loop-history retention cap; the rows and totals below cover the retained iterations only \u2014 the dropped ones are not $0.00, they are unknown._`);
    lines.push("");
    if (entries.length === 0) {
      lines.push("None yet \u2014 this loop has not landed an iteration.");
      lines.push("");
    } else {
      const spans = iterationDurations(entries, goal.setAt);
      entries.forEach((entry, index) => {
        lines.push(...iterationLines(entry, spans[index] ?? 0));
        lines.push("");
      });
    }
  }
  return lines;
}
function dossierVerdictTrail(goal) {
  const lines = [];
  const history = goal.history ?? [];
  const historyDropped = goal.historyDropped ?? 0;
  const totalTrail = history.length + historyDropped;
  lines.push(historyDropped > 0 ? `## Verdict trail (${history.length} most recent of ${totalTrail} evaluated turns)` : `## Verdict trail (${history.length} evaluated turn${history.length === 1 ? "" : "s"})`);
  if (historyDropped > 0)
    lines.push(`_${historyDropped} earlier verdict${historyDropped === 1 ? "" : "s"} dropped by the verdict-trail retention cap; the tallies and rows below cover the retained turns only \u2014 the dropped ones are unknown, never inferred._`);
  lines.push("");
  if (history.length === 0) {
    lines.push("No turns have been evaluated yet.");
    lines.push("");
  } else {
    lines.push(...verdictTable(history));
    lines.push("");
    const counts = verdictCounts(history);
    const zeroToolMet = history.filter((entry) => entry.verdict === "met" && entry.toolCalls === 0).length;
    const tally = [`met ${counts.met}`, `not_met ${counts.not_met}`, `impossible ${counts.impossible}`];
    if (zeroToolMet > 0)
      tally.push(`${zeroToolMet} met with zero tool calls (condition already held at HEAD)`);
    lines.push(historyDropped > 0 ? `Tallies: ${tally.join(" \xB7 ")} \xB7 retained turns only` : `Tallies: ${tally.join(" \xB7 ")}`);
    lines.push("");
    lines.push(...verdictProse(history));
    lines.push("");
  }
  return lines;
}
function dossierTail(goal, nowMs) {
  const lines = [];
  const entries = goal.loopHistory ?? [];
  lines.push("## Boundary compaction");
  lines.push("");
  lines.push(...boundaryCompactLines(goal, nowMs));
  lines.push("");
  lines.push("## Re-anchor");
  lines.push("");
  lines.push(...reanchorLines(goal));
  lines.push("");
  lines.push("## Verify gate");
  lines.push("");
  lines.push(...verifyLines(goal));
  lines.push("");
  const totals = loopTotals(entries, goal.setAt);
  lines.push("## Totals");
  lines.push("");
  lines.push(`- Iterations complete: ${totals.iterations}`);
  lines.push(`- Turns: ${totals.turns} \xB7 Tool calls: ${totals.tools}`);
  if (totals.spanMs > 0)
    lines.push(`- Wall span (first iteration \u2192 last landing): ${formatDuration(totals.spanMs)}`);
  if (totals.spend) {
    const partial = totals.spend.measured < totals.iterations ? ` (${totals.spend.measured} of ${totals.iterations} iterations measured)` : "";
    lines.push(`- Spend across iterations: ${formatCost(totals.spend.total)}${partial}`);
  } else if (entries.length > 0) {
    lines.push("- Spend across iterations: no iteration carried a measurement");
  }
  lines.push("");
  lines.push("---");
  lines.push("_goal-loop dossier \xB7 source: plugin record \xB7 nothing above was re-verified; it is the record's own bookkeeping._");
  return lines;
}
function buildLoopDossier(goal, nowMs) {
  const isLoop = Boolean(goal.loopEnabled);
  return [
    ...dossierHead(goal, isLoop, isoOf(nowMs)),
    ...dossierIterations(goal, isLoop),
    ...dossierVerdictTrail(goal),
    ...dossierTail(goal, nowMs)
  ].join(`
`);
}

// src/core/errors.ts
function formatValue(value) {
  if (typeof value === "bigint")
    return `${value}n`;
  if (typeof value === "symbol" || typeof value === "function")
    return String(value);
  const json = JSON.stringify(value);
  return json === undefined ? String(value) : json;
}
function errorMessage(error) {
  if (error instanceof Error)
    return error.message;
  if (typeof error === "object" && error !== null && "message" in error)
    return String(error.message);
  return String(error);
}
var FREE_USAGE_CODE = String.raw`freeusage(?:limit|error)(?:error)?`;
var QUOTA_CODE = new RegExp(String.raw`\b(?:(?:rate|tpm|usage|free|request)[_-]*)+(?:limit|quota)(?:[_-]*(?:error|exceeded|reached|hit|exhausted))*\b|\b${FREE_USAGE_CODE}\b|\btoo[_-]*many[_-]*requests\b|\bquota[_-]*(?:exceeded|reached|exhausted)\b|\binsufficient[_-]*quota\b`, "i");
var FREE_USAGE_ERROR = new RegExp(String.raw`\b${FREE_USAGE_CODE}\b|\bfree[\s_-]*usage[\s_-]*limit[\s_-]*error\b`, "i");

// src/tui-error.ts
var USER_ERROR_MAX_LENGTH = 200;
var STACK_FRAME = /^\s*at\s+/;
var ERROR_PREFIX = /^(?:[A-Za-z][A-Za-z0-9]*Error):\s*/;
var NULLISH = new Set(["null", "undefined", "[object Object]"]);
var SYSTEM_PHRASES = [
  [/^ENOENT\b/, "file or directory not found"],
  [/^EACCES\b/, "permission denied"],
  [/^EPERM\b/, "operation not permitted"],
  [/^ENOTDIR\b/, "path is not a directory"],
  [/^EISDIR\b/, "path is a directory"],
  [/^EEXIST\b/, "file already exists"]
];
function userFacingError(error, maxLength = USER_ERROR_MAX_LENGTH) {
  const raw = errorMessage(error);
  const plain = raw.split(`
`).filter((line) => !STACK_FRAME.test(line)).join(" ").replace(ERROR_PREFIX, "").replace(/\s+/g, " ").trim();
  const friendly = SYSTEM_PHRASES.find(([pattern]) => pattern.test(plain))?.[1] ?? plain;
  if (!friendly || NULLISH.has(friendly))
    return "an unexpected error occurred";
  const width = Number.isFinite(maxLength) && maxLength > 1 ? Math.floor(maxLength) : USER_ERROR_MAX_LENGTH;
  return friendly.length > width ? `${friendly.slice(0, width - 1)}\u2026` : friendly;
}

// src/tui/dialog/status.tsx
import { createElement as _$createElement3, setProp as _$setProp3, insertNode as _$insertNode2, createTextNode as _$createTextNode2, insert as _$insert3, effect as _$effect3, memo as _$memo3, createComponent as _$createComponent2, use as _$use } from "@opentui/solid";
import { For as For2, Show as Show2, createEffect, createMemo as createMemo2, createSignal as createSignal2, onCleanup as onCleanup2, untrack } from "solid-js";
import { TextAttributes as TextAttributes3 } from "@opentui/core";

// src/core/find.ts
var FOLD_MEMO_LIMIT = 8192;
var fold = memoizeBounded((text) => text.toLowerCase(), FOLD_MEMO_LIMIT);
var contains = (foldText, foldQuery) => foldText.includes(foldQuery);
var isBlank = (query) => query.trim().length === 0;
var findMatches = (texts, query) => {
  if (isBlank(query))
    return texts.map(() => false);
  const q = fold(query);
  return texts.map((text) => contains(fold(text), q));
};
var countMatches = (texts, query) => {
  if (isBlank(query))
    return 0;
  const q = fold(query);
  let total = 0;
  for (const text of texts) {
    const line = fold(text);
    let index = line.indexOf(q);
    while (index !== -1) {
      total += 1;
      index = line.indexOf(q, index + q.length);
    }
  }
  return total;
};
var segmentLine = (text, query) => {
  if (isBlank(query))
    return [{ text, match: false }];
  const q = fold(query);
  const line = fold(text);
  if (line.length !== text.length || q.length !== query.length) {
    return contains(line, q) ? [{ text, match: true }] : [{ text, match: false }];
  }
  const first = line.indexOf(q);
  if (first === -1)
    return [{ text, match: false }];
  const segments = [];
  let cursor = 0;
  let index = first;
  while (index !== -1) {
    if (index > cursor)
      segments.push({ text: text.slice(cursor, index), match: false });
    segments.push({ text: text.slice(index, index + q.length), match: true });
    cursor = index + q.length;
    index = line.indexOf(q, cursor);
  }
  if (cursor < text.length)
    segments.push({ text: text.slice(cursor), match: false });
  return segments;
};
var matchLabel = (count) => {
  if (!Number.isFinite(count) || count <= 0)
    return "no matches";
  const n = Math.floor(count);
  return `${n} ${n === 1 ? "match" : "matches"}`;
};

// src/core/constants.ts
var COMPACT_MISS_RETRY = 2;

// src/hud/index.ts
var RETRY_HOT_THRESHOLD = 3;
var isRetryStuck = (goal) => goal.retries >= RETRY_HOT_THRESHOLD;
var currentTurnCount = (goal) => Math.max(totalVerdictCount(goal), nonNegative(goal.turns));
var isCompactHot = (goal) => {
  const pending = goal.loopCompact;
  return Boolean(pending && pending.landedAt === undefined && pending.misses >= COMPACT_MISS_RETRY);
};
var compactMarker = (compact, ascii = false) => {
  if (!compact)
    return;
  if (compact.landedAt !== undefined)
    return { text: ascii ? "landed" : "landed \u2713", tone: "landed" };
  if (compact.stalenessUnknown === true)
    return { text: "unknown", tone: "unknown" };
  if (compact.misses >= 1)
    return { text: ascii ? `missed x${compact.misses}` : `missed \xD7${compact.misses}`, tone: "missed" };
  if ((compact.unmeasurableTicks ?? 0) > 0)
    return { text: "unmeasurable", tone: "unknown" };
  return { text: "pending", tone: "pending" };
};
var waitingOnSubagents = (goal) => goal.status === "active" && goal.evaluating !== true && (goal.waitingSubagents ?? 0) > 0;
var activityWord = (goal) => {
  if (goal.evaluating)
    return "checking";
  if (goal.waiting) {
    const count = goal.waitingSubagents ?? 0;
    return count > 1 ? `waiting for ${count} subagents` : count === 1 ? "waiting for subagent" : "waiting";
  }
  if (goal.queued)
    return "queued";
  return isRetryStuck(goal) ? "stuck" : "active";
};
var stateWord = (goal) => goal.status === "paused" ? "paused" : activityWord(goal);
var compactMarkerFg = (theme, tone, mono) => {
  if (mono)
    return theme.text.muted;
  const fb = theme.text.feedback;
  if (tone === "landed")
    return (fb.success ?? fb.info).base;
  if (tone === "missed")
    return fb.warning.base;
  return theme.text.faint;
};
var workflowRows = (goal, ascii = false) => {
  const rows = [];
  const pending = goal.pendingEvaluation;
  if (pending) {
    rows.push({ label: "judge", text: `${pending.phase} pending \xB7 turn ${pending.turn} \xB7 ${pending.tools} tools`, tone: "info" });
  } else if (goal.evaluating) {
    rows.push({ label: "judge", text: "evaluating now", tone: "info" });
  }
  const children = goal.waitingSubagents ?? 0;
  if (children > 0) {
    rows.push({ label: "children", text: `${children} ${children === 1 ? "subagent" : "subagents"} holding evaluation`, tone: "warning" });
  }
  if (goal.queued) {
    rows.push({ label: "steer", text: "wake queued in the host inbox", tone: "info" });
  }
  const compact = goal.loopCompact;
  if (compact && compact.misses > 0) {
    rows.push({ label: "compact", text: `${compact.misses} ${ascii ? "misses" : "miss\xD7"} \xB7 iteration ${compact.iteration}`, tone: "warning" });
  }
  const verification = goal.lastVerification;
  if (verification) {
    rows.push({
      label: "verify",
      text: `${Math.max(0, verification.checks.length - verification.missing.length)}/${verification.checks.length} checks${verification.pass ? ascii ? " ok" : " \u2713" : ""}`,
      tone: verification.pass ? "success" : "warning"
    });
  }
  return rows;
};
var flowBadge = (goal, ascii = false) => {
  const rows = workflowRows(goal, ascii);
  if (rows.length === 0)
    return;
  const glyph = (tone) => ascii ? tone === "warning" ? "!" : tone === "success" ? "+" : ">" : tone === "warning" ? "\u25C6" : tone === "success" ? "\u2713" : "\u25B8";
  return rows.map((row) => `${glyph(row.tone)} ${row.label}`).join(ascii ? " | " : " \xB7 ");
};
var hudArmEnabled = (hasGoal, statusDialogOpen) => hasGoal && !statusDialogOpen;
var fitLadder = (rungs, budget, ellipsis = "\u2026") => {
  for (const rung of rungs) {
    if (cellWidth(rung) <= budget)
      return rung;
  }
  return truncate(rungs[rungs.length - 1], Math.max(0, Math.floor(budget)), ellipsis);
};
var CONTEXT_MENU_COPY_CONDITION = "copy-condition";
var CONTEXT_MENU_COPY_REASON = "copy-reason";
var CONTEXT_MENU_COPY_SUMMARY = "copy-summary";
var CONTEXT_MENU_COPY_DOSSIER = "copy-dossier";
var CONTEXT_MENU_SAVE_DOSSIER = "save-dossier";
var CONTEXT_MENU_CLEAR = "clear";
var contextMenuRows = (args) => [
  { id: CONTEXT_MENU_COPY_CONDITION, text: "copy condition", enabled: true, danger: false },
  { id: CONTEXT_MENU_COPY_REASON, text: "copy evaluator reason", enabled: args.hasReason, danger: false },
  { id: CONTEXT_MENU_COPY_SUMMARY, text: "copy latest summary", enabled: args.hasSummary, danger: false },
  { id: CONTEXT_MENU_COPY_DOSSIER, text: "copy dossier", enabled: args.hasDossier, danger: false },
  { id: CONTEXT_MENU_SAVE_DOSSIER, text: "save dossier file", enabled: args.hasDossier, danger: false },
  { id: CONTEXT_MENU_CLEAR, text: "clear goal", enabled: true, danger: true }
];
var nextMenuIndex = (index, delta, rows) => {
  const count = rows.length;
  if (count === 0)
    return 0;
  const norm = (index % count + count) % count;
  if (delta === 0)
    return norm;
  const step = Math.sign(delta);
  let next = norm;
  for (let pass = 0;pass < count; pass += 1) {
    next = ((next + step) % count + count) % count;
    if (rows[next].enabled)
      return next;
  }
  return norm;
};
var pillModel = (goal, elapsed, ascii = false, budget = Number.POSITIVE_INFINITY, phase) => {
  const state = stateWord(goal);
  const count = currentTurnCount(goal);
  const turns = count > 0 ? ` \xB7 ${count} turn${count === 1 ? "" : "s"} evaluated` : "";
  const retrying = isRetryStuck(goal) ? ` \xB7 retry ${goal.retries}` : "";
  const tone = goal.status === "paused" ? "paused" : isRetryStuck(goal) ? "retrying" : isCompactHot(goal) ? "hot" : goal.evaluating ? "evaluating" : goal.waiting ? "waiting" : "armed";
  const glyph = stateGlyph(goal, ascii, phase);
  if (goal.loopEnabled) {
    const cap = typeof goal.loopMaxLoops === "number" && goal.loopMaxLoops > 0 ? `/${goal.loopMaxLoops}` : "";
    const pips = renderPips(completedIterationCount(goal), goal.loopMaxLoops, ascii);
    const pending = goal.loopCompact && !goal.loopCompact.landedAt ? goal.loopCompact : undefined;
    const compacting = pending ? ` \xB7 compact pending${pending.misses > 0 ? ` (${pending.misses}/${COMPACT_MISS_CAP})` : ""}` : "";
    const core = `${glyph} loop \xB7 v${goal.loopIteration ?? 1}${cap}`;
    const head = ` \xB7 ${state} \xB7 ${formatDurationCoarse(elapsed)}`;
    const pipSeg = pips ? ` ${pips}` : "";
    const text = fitLadder([`${core}${pipSeg}${head}${turns}${compacting}${retrying}`, `${core}${pipSeg}${head}${turns}${compacting}`, `${core}${pipSeg}${head}${turns}`, `${core}${pipSeg}${head}`, `${core}${head}`], budget, ascii ? "..." : "\u2026");
    return { text, tone };
  }
  const core = `${glyph} goal ${state} \xB7 ${formatDurationCoarse(elapsed)}`;
  const text = fitLadder([`${core}${turns}${retrying}`, `${core}${turns}`, core], budget, ascii ? "..." : "\u2026");
  return { text, tone };
};
var STALE_LIVE_ENTRY_MS = 30000;
var staleUnprovenSessionIDs = (entries, nowMs, minAgeMs = STALE_LIVE_ENTRY_MS) => Object.entries(entries).filter(([, entry]) => nowMs - (entry?.receivedAt ?? 0) >= minAgeMs).filter(([, entry]) => entry?.goal == null || isLive(entry.goal.status)).map(([sessionID]) => sessionID);
var RECENT_TERMINAL_WINDOW_MS = 10 * 60000;
var staleRecentlyTerminalSessionIDs = (entries, nowMs, minAgeMs = STALE_LIVE_ENTRY_MS, windowMs = RECENT_TERMINAL_WINDOW_MS) => Object.entries(entries).filter(([, entry]) => entry?.goal != null && !isLive(entry.goal.status)).filter(([, entry]) => entry?.terminalAt !== undefined && nowMs - entry.terminalAt <= windowMs).filter(([, entry]) => nowMs - (entry?.receivedAt ?? 0) >= minAgeMs).map(([sessionID]) => sessionID);
var expiredTerminalSessionIDs = (entries, nowMs, keep, windowMs = RECENT_TERMINAL_WINDOW_MS) => Object.entries(entries).filter(([sessionID]) => sessionID !== keep).filter(([, entry]) => entry?.goal != null && !isLive(entry.goal.status)).filter(([, entry]) => entry?.terminalAt !== undefined && nowMs - entry.terminalAt > windowMs).map(([sessionID]) => sessionID);
var TERMINAL_ACK_MS = 45000;
var ACK_FLASH_MS = 1700;
var LANDING_ACK_MS = 3000;
var LANDING_SUFFIX = " \xB7 landed \u2713";
var LANDING_SUFFIX_ASCII = " \xB7 landed +";
var landingSuffix = (ascii = false) => ascii ? LANDING_SUFFIX_ASCII : LANDING_SUFFIX;
var pillMotionNeeded = (args) => args.working === true || args.evaluating === true || args.hot === true || args.flashing === true || args.landing === true;
var terminalPill = (goal, elapsed, ascii = false, budget) => {
  const tone = goal.status === "achieved" ? "achieved" : goal.status === "impossible" ? "impossible" : goal.status === "failed" ? "failed" : undefined;
  if (!tone)
    return;
  const glyph = terminalGlyph(goal.status, ascii);
  const word = goal.status === "achieved" ? goal.loopEnabled ? "complete" : "achieved" : goal.status;
  const turns = goal.turns > 0 ? ` \xB7 ${goal.turns} turn${goal.turns === 1 ? "" : "s"}` : "";
  const span = `${formatDurationCoarse(elapsed)}${turns}`;
  const text = goal.loopEnabled ? (() => {
    const cap = typeof goal.loopMaxLoops === "number" && goal.loopMaxLoops > 0 ? `/${goal.loopMaxLoops}` : "";
    const iteration = Math.max(1, goal.loopIteration ?? completedIterationCount(goal) + 1);
    return `${glyph} loop ${word} \xB7 v${iteration}${cap} \xB7 ${span}`;
  })() : `${glyph} goal ${word} \xB7 ${span}`;
  if (budget !== undefined && Number.isFinite(budget)) {
    const cap = Math.max(1, Math.floor(budget));
    if (cellWidth(text) > cap)
      return { text: truncate(text, cap, ascii ? "..." : "\u2026"), tone };
  }
  return { text, tone };
};
var PIN_MIN_WIDTH = 12;
var BREATH_PERIOD_MS = 2400;
var BREATH_PHASE_MS = BREATH_PERIOD_MS / 4;
var BREATH_WAVE = ["\u25E6", "\u25CB", "\u25CE", "\u25CB"];
var BREATH_REST = "\u25CB";
var breathGlyph = (phase, ascii = false) => {
  if (ascii)
    return "*";
  if (phase === undefined || !Number.isFinite(phase))
    return BREATH_REST;
  return BREATH_WAVE[(Math.floor(phase) % 4 + 4) % 4];
};
var breathCrest = (phase) => phase !== undefined && Number.isFinite(phase) && (Math.floor(phase) % 4 + 4) % 4 === 2;
var stateGlyph = (goal, ascii, phase) => {
  if (goal.status === "paused")
    return ascii ? "|" : "\u2016";
  if (isRetryStuck(goal))
    return ascii ? "*" : "\u25CF";
  if ((goal.waiting === true || goal.queued === true) && goal.evaluating !== true)
    return ascii ? "o" : "\u25EF";
  return breathGlyph(phase, ascii);
};
var terminalGlyph = (status, ascii) => {
  if (ascii)
    return status === "achieved" ? "+" : status === "impossible" ? "?" : "x";
  return status === "achieved" ? "\u25CF" : status === "impossible" ? "\u25CC" : "\u2717";
};
var PIN_PREFIX = " \xB7 pin: ";
var pinSuffix = (condition, conditionMax, ascii = false) => {
  const budget = Math.floor(conditionMax);
  if (!Number.isFinite(budget) || budget < PIN_MIN_WIDTH)
    return "";
  const flat = condition.replace(/\s+/g, " ").trim();
  if (flat.length === 0)
    return "";
  return `${PIN_PREFIX}${truncate(flat, budget, ascii ? "..." : "\u2026")}`;
};
var motionDisabled = (env) => env.NO_COLOR !== undefined || env.TERM === "dumb";
var stateAccentColor = (theme, status, stuck, mono) => {
  if (mono)
    return status === "cleared" ? theme.text.faint : theme.text.base;
  if (status === "paused" || status === "impossible")
    return theme.text.feedback.warning.base;
  if (status === "active")
    return stuck ? theme.text.feedback.warning.base : theme.text.feedback.info.base;
  if (status === "achieved")
    return theme.text.feedback.info.base;
  if (status === "failed")
    return theme.text.feedback.error?.base ?? theme.text.feedback.warning.base;
  return theme.text.faint;
};
var borderAccentColor = (theme, status, accent, mono) => {
  if (mono)
    return theme.border?.base ?? theme.text.faint;
  if (status === "achieved")
    return theme.text.feedback.info.base;
  if (status === "failed")
    return theme.text.feedback.error?.base ?? theme.text.feedback.warning.base;
  if (status === "impossible" || status === "paused" || accent.hot === true || accent.stuck === true)
    return theme.text.feedback.warning.base;
  return theme.border?.base ?? theme.text.faint;
};
var verdictAccentColor = (theme, verdict, mono) => {
  if (verdict === "met")
    return mono ? theme.text.base : theme.text.feedback.info.base;
  if (verdict === "impossible")
    return mono ? theme.text.base : theme.text.feedback.warning.base;
  return theme.text.faint;
};
var verdictEntryAccentColor = (theme, entry, mono) => {
  if (mono)
    return verdictAccentColor(theme, entry.verdict, true);
  if (entry.verdict === "impossible")
    return theme.text.feedback.warning.base;
  if (entry.verdict === "met")
    return entry.toolCalls === undefined || entry.toolCalls === 0 ? theme.text.feedback.info.base : theme.text.feedback.success?.base ?? theme.text.feedback.info.base;
  if (entry.verdict === "not_met" && entry.toolCalls === 0)
    return theme.text.feedback.warning.base;
  return verdictAccentColor(theme, entry.verdict, false);
};
var achievedAckAccentColor = (theme, history, mono = false) => {
  if (mono)
    return theme.text.base;
  const last = history && history.length > 0 ? history[history.length - 1] : undefined;
  const worked = last?.verdict === "met" && typeof last.toolCalls === "number" && last.toolCalls > 0;
  return worked ? theme.text.feedback.success?.base ?? theme.text.feedback.info.base : theme.text.feedback.info.base;
};
var fixAccentColor = (theme, tone, mono) => {
  if (mono)
    return theme.text.base;
  return tone === "error" ? theme.text.feedback.error?.base ?? theme.text.feedback.warning.base : theme.text.feedback.warning.base;
};
var remediationFor = (goal) => {
  if (goal.status === "failed") {
    const label = goal.failureLabel;
    return { tone: "error", text: label ? `${label} - /goal clear to reset` : `goal failed - /goal clear to reset` };
  }
  if (goal.status === "impossible") {
    return { tone: "warning", text: `judged impossible \xB7 rephrase the condition, else /goal clear` };
  }
  if (goal.status === "paused") {
    const cause = goal.pauseCause;
    if (cause === "cap")
      return { tone: "warning", text: `turn cap reached \xB7 /goal clear or set a new goal - a message will not extend it` };
    if (cause === "stall")
      return { tone: "warning", text: `no tool use for ${Math.floor(nonNegative(goal.stall))} turns \xB7 send a message to resume, or /goal clear` };
    if (cause === "repeated_failure")
      return { tone: "warning", text: `repeated not_met failure signature \xB7 rotate strategy, narrow scope, or produce a diagnostic artifact, then send a message to resume (or /goal clear)` };
    if (cause === "usage_limit")
      return { tone: "warning", text: `free usage limit on the judge \xB7 set a separate evaluator.model or wait for the quota window, then send a message to resume (or /goal clear)` };
    if (cause === "user")
      return { tone: "warning", text: `interrupted \xB7 send a message to resume` };
    return { tone: "warning", text: `paused \xB7 send a message to resume, or /goal clear` };
  }
  if (isRetryStuck(goal)) {
    return { tone: "warning", text: `${goal.retries} failed turns in a row \xB7 check provider quota or settings \xB7 else /goal clear` };
  }
  const pending = goal.loopCompact && goal.loopCompact.landedAt === undefined ? goal.loopCompact : undefined;
  if (pending && pending.misses >= COMPACT_MISS_RETRY) {
    return {
      tone: "warning",
      text: `compact pending ${pending.misses}/${COMPACT_MISS_CAP} \xB7 send a message for a safe point \xB7 else set evaluator.verifyCommand`
    };
  }
  const streak = verdictStreak(goal.history ?? []);
  const streakIsLowerBound = (goal.historyDropped ?? 0) > 0 && streak.count >= (goal.history?.length ?? 0);
  if (streak.verdict === "not_met" && streak.count >= 3) {
    return {
      tone: "warning",
      text: streakIsLowerBound ? `at least ${streak.count} not_met in a row \xB7 consider evaluator.verifyCommand` : `${streak.count}x not_met in a row \xB7 consider evaluator.verifyCommand`
    };
  }
  return;
};
var EVALUATOR_HINT_CARD = "the evaluator reads only the transcript";
var EVALUATOR_HINT_FULL = `${EVALUATOR_HINT_CARD} - it cannot run commands; prove the condition with visible output`;
var evaluatorHint = (goal) => {
  if (goal.status !== "active")
    return null;
  if (goal.turns > 0)
    return null;
  if ((goal.history?.length ?? 0) > 0)
    return null;
  if (remediationFor(goal))
    return null;
  return { card: EVALUATOR_HINT_CARD, full: EVALUATOR_HINT_FULL };
};

// src/core/dossier-view.ts
var dossierLines = (markdown) => {
  const lines = markdown.replace(/\r\n?/g, `
`).split(`
`);
  let fenceLength;
  const out = [];
  for (const raw of lines) {
    const run = fenceRun(raw);
    if (run !== undefined) {
      if (fenceLength === undefined) {
        fenceLength = run;
        out.push({ kind: "fence", text: raw.trim() });
        continue;
      }
      if (run >= fenceLength) {
        fenceLength = undefined;
        out.push({ kind: "fence", text: raw.trim() });
        continue;
      }
      out.push({ kind: "fence", text: raw });
      continue;
    }
    if (fenceLength !== undefined) {
      out.push({ kind: "fence", text: raw });
      continue;
    }
    if (raw.trim().length === 0) {
      out.push({ kind: "blank", text: "" });
      continue;
    }
    if (raw.startsWith("# ")) {
      out.push({ kind: "title", text: raw.slice(2) });
      continue;
    }
    if (raw.startsWith("### ")) {
      out.push({ kind: "section", text: raw.slice(4) });
      continue;
    }
    if (raw.startsWith("## ")) {
      out.push({ kind: "section", text: raw.slice(3) });
      continue;
    }
    if (raw === ">") {
      out.push({ kind: "quote", text: "" });
      continue;
    }
    if (raw.startsWith("> ")) {
      out.push({ kind: "quote", text: raw.slice(2) });
      continue;
    }
    if (raw.startsWith("|")) {
      out.push({ kind: "table", text: raw });
      continue;
    }
    if (raw.startsWith("- ")) {
      out.push({ kind: "bullet", text: raw.slice(2) });
      continue;
    }
    out.push({ kind: "body", text: raw });
  }
  return out;
};

// src/core/dossier-outline.ts
var DOSSIER_OUTLINE_LABEL_MAX = 12;
var slugOf = (text) => {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "section";
};
var HAND_LABELS = [
  ["objective", "objective"],
  ["condition", "condition"],
  ["status", "status"],
  ["completed iterations", "iterations"],
  ["verdict trail", "verdicts"],
  ["boundary compaction", "compaction"],
  ["re-anchor", "re-anchor"],
  ["verify gate", "verify"],
  ["totals", "totals"]
];
var labelOf = (title) => {
  const lower = title.toLowerCase();
  for (const [prefix, label] of HAND_LABELS) {
    if (lower.startsWith(prefix))
      return label;
  }
  return truncate(title, DOSSIER_OUTLINE_LABEL_MAX);
};
var dossierOutline = (markdown) => {
  const lines = markdown.replace(/\r\n?/g, `
`).split(`
`);
  let fenceLength;
  const headings = [];
  for (let i = 0;i < lines.length; i += 1) {
    const raw = lines[i];
    const run = fenceRun(raw);
    if (run !== undefined) {
      if (fenceLength === undefined) {
        fenceLength = run;
        continue;
      }
      if (run >= fenceLength) {
        fenceLength = undefined;
        continue;
      }
      continue;
    }
    if (fenceLength !== undefined)
      continue;
    if (raw.startsWith("## ")) {
      headings.push({ line: i, title: raw.slice(3) });
    }
  }
  const used = new Set;
  const out = [];
  for (let i = 0;i < headings.length; i += 1) {
    const heading = headings[i];
    const endLine = i + 1 < headings.length ? headings[i + 1].line : lines.length;
    const base = slugOf(heading.title);
    let id = base;
    for (let n = 2;used.has(id); n += 1)
      id = `${base}-${n}`;
    used.add(id);
    out.push({
      id,
      label: labelOf(heading.title),
      title: heading.title,
      startLine: heading.line,
      endLine,
      raw: lines.slice(heading.line, endLine).join(`
`)
    });
  }
  return out;
};

// src/core/verify-record.ts
import { execFileSync } from "child_process";

// src/core/record-attestation.ts
function recordShaMentions(goal) {
  const mentions = [];
  const index = new Map;
  for (const entry of goal.loopHistory ?? []) {
    const sha = typeof entry.sha === "string" ? entry.sha.trim() : "";
    if (!sha)
      continue;
    const at = index.get(sha);
    if (at !== undefined) {
      mentions[at].iterations.push(entry.version);
      continue;
    }
    index.set(sha, mentions.length);
    mentions.push({ sha, iterations: [entry.version] });
  }
  return mentions;
}
function sweepRecordMentions(goal, probe, positive, negative) {
  const checks = recordShaMentions(goal).map((m) => {
    let answer;
    try {
      answer = probe(m.sha);
    } catch {
      answer = "unknown";
    }
    const status = answer === true ? positive : answer === false ? negative : "unknown";
    return { sha: m.sha, shortSha: shortSha(m.sha), iterations: m.iterations, status };
  });
  let positiveCount = 0;
  let negativeCount = 0;
  let unknown = 0;
  let mentions = 0;
  for (const check of checks) {
    if (check.status === positive)
      positiveCount += 1;
    else if (check.status === negative)
      negativeCount += 1;
    else
      unknown += 1;
    mentions += check.iterations.length;
  }
  return { checks, unique: checks.length, mentions, positive: positiveCount, negative: negativeCount, unknown };
}
function renderRecordReport(goal, input, format, nowMs, directory) {
  const stamp = stampOf(nowMs);
  const conditionCell = conditionCellOf(goal.condition);
  const statusCell = (status) => recordStatusCell(status, format.positive, format.negative);
  const lines = [
    format.title,
    "",
    `- Generated: ${stamp}`,
    `- Repository: ${directory}`,
    `- Condition: ${conditionCell}`,
    `- Shas quoted by the record: ${input.unique} unique across ${input.mentions} mention${input.mentions === 1 ? "" : "s"}`,
    "",
    `| sha | quoted at | ${format.columnHeader} |`,
    "| --- | --- | --- |"
  ];
  for (const check of input.checks) {
    lines.push(`| ${check.shortSha} | ${iterationList(check.iterations)} | ${statusCell(check.status)} |`);
  }
  if (input.checks.length === 0)
    lines.push("| \u2014 | \u2014 | \u2014 |");
  lines.push("", format.countsLine, "", format.footer, "");
  return lines.join(`
`);
}
function recordSummaryLine(counts, format) {
  if (counts.unique === 0)
    return format.none;
  if (counts.negative === 0 && counts.unknown === 0)
    return format.success(counts);
  if (counts.negative > 0)
    return format.failure(counts);
  return format.unknown(counts);
}
function recordAckSegment(counts, ascii, format) {
  const ok = ascii ? "+" : "\u2713";
  const bad = ascii ? "-" : "\u2717";
  if (counts.unique === 0)
    return ascii ? format.noneAscii : format.noneUnicode;
  if (counts.negative > 0)
    return ` (${bad} ${counts.negative} of ${counts.unique} ${format.negative})`;
  if (counts.unknown > 0)
    return ` (! ${counts.unknown} of ${counts.unique} ${format.unknown})`;
  return ` (${ok} ${counts.positive}/${counts.unique} ${format.positive})`;
}
function recordCellHelpers() {
  const cell = (status, positive, negative) => recordStatusCell(status, positive, negative);
  return {
    verifyCell: (status) => cell(status, "present", "missing"),
    reachCell: (status) => cell(status, "ancestor", "unreached"),
    signCell: (status) => cell(status, "verified", "unverified")
  };
}

// src/core/verify-record.ts
var GIT_TIMEOUT_MS = 1e4;
function gitCatFileProbe(cwd) {
  return (sha) => {
    try {
      execFileSync("git", ["-C", cwd, "cat-file", "-e", sha], { stdio: "ignore", timeout: GIT_TIMEOUT_MS });
      return true;
    } catch (error) {
      const status = error?.status;
      if (typeof status === "number")
        return false;
      return "unknown";
    }
  };
}
function verifyRecord(goal, probe) {
  const swept = sweepRecordMentions(goal, probe, "present", "missing");
  return {
    checks: swept.checks,
    unique: swept.unique,
    mentions: swept.mentions,
    present: swept.positive,
    missing: swept.negative,
    unknown: swept.unknown
  };
}
function verifyReportMarkdown(goal, verification, nowMs, directory) {
  return renderRecordReport(goal, verification, {
    title: "# /loop record verification",
    columnHeader: "resolves",
    countsLine: `- Present: ${verification.present} \xB7 missing: ${verification.missing} \xB7 unknown: ${verification.unknown}`,
    footer: "Existence is not ancestry: a sha that resolves here may still belong to a rewritten history elsewhere. A sha that does not resolve is an unresolvable receipt, not proof of misconduct \u2014 the record says what HEAD was, this report says what the repository still holds. Unknown means git could not answer (no binary, not a repository, timed out) \u2014 never counted as missing. Existence is checked at the directory named above, at generation time, and says nothing about the working tree's cleanliness.",
    positive: "present",
    negative: "missing"
  }, nowMs, directory);
}
function verifySummaryLine(verification) {
  return recordSummaryLine({
    unique: verification.unique,
    positive: verification.present,
    negative: verification.missing,
    unknown: verification.unknown
  }, {
    none: "record quotes no shas to verify",
    success: (v) => `record verifies: ${v.positive} of ${v.unique} shas resolve`,
    failure: (v) => `record does not verify: ${v.negative} of ${v.unique} shas unresolvable`,
    unknown: (v) => `record unverifiable: ${v.unknown} of ${v.unique} shas could not be checked`
  });
}
function verifyAckSegment(verification, ascii) {
  return recordAckSegment({
    unique: verification.unique,
    positive: verification.present,
    negative: verification.missing,
    unknown: verification.unknown
  }, ascii, {
    noneAscii: " (no shas)",
    noneUnicode: " (no shas to verify)",
    negative: "unresolvable",
    unknown: "unknown",
    positive: "resolve"
  });
}

// src/core/reach-record.ts
import { execFileSync as execFileSync2 } from "child_process";
var REACH_TIMEOUT_MS = 1e4;
function gitAncestorProbe(cwd) {
  return (sha) => {
    try {
      execFileSync2("git", ["-C", cwd, "merge-base", "--is-ancestor", sha, "HEAD"], { stdio: "ignore", timeout: REACH_TIMEOUT_MS });
      return true;
    } catch (error) {
      const status = error?.status;
      if (status === 0)
        return true;
      if (status === 1)
        return false;
      return "unknown";
    }
  };
}
function reachRecord(goal, probe) {
  const swept = sweepRecordMentions(goal, probe, "ancestor", "unreached");
  return {
    checks: swept.checks,
    unique: swept.unique,
    mentions: swept.mentions,
    ancestors: swept.positive,
    unreached: swept.negative,
    unknown: swept.unknown
  };
}
function reachReportMarkdown(goal, reach, nowMs, directory) {
  return renderRecordReport(goal, reach, {
    title: "# /loop record ancestry",
    columnHeader: "on this line",
    countsLine: `- On this line (ancestor of HEAD): ${reach.ancestors} \xB7 not on this line: ${reach.unreached} \xB7 unknown: ${reach.unknown}`,
    footer: "Not on this line is not misconduct: the sha may live on another branch, may have been rebased away, or this record may predate the merge that carried it. Existence is not ancestry, and ancestry is not content \u2014 a sha that belongs to this history may still carry a tree you have not read, and a sha that resolves here may still belong elsewhere. This report asks one question, per sha, of the repository at the directory named above, at generation time, and says nothing about which ref the work landed on, signatures, the working tree's cleanliness, or the content of any commit. Unknown means git could not answer (no binary, not a repository, unparseable sha, timed out) \u2014 never counted as \u201Cno\u201D.",
    positive: "ancestor",
    negative: "unreached"
  }, nowMs, directory);
}
function reachSummaryLine(reach) {
  return recordSummaryLine({
    unique: reach.unique,
    positive: reach.ancestors,
    negative: reach.unreached,
    unknown: reach.unknown
  }, {
    none: "record quotes no shas to place on this line",
    success: (v) => `record reaches HEAD: ${v.positive} of ${v.unique} shas on this line`,
    failure: (v) => `record does not reach HEAD: ${v.negative} of ${v.unique} shas not on this line`,
    unknown: (v) => `record unverifiable: ${v.unknown} of ${v.unique} shas could not be placed`
  });
}
function reachAckSegment(reach, ascii) {
  return recordAckSegment({
    unique: reach.unique,
    positive: reach.ancestors,
    negative: reach.unreached,
    unknown: reach.unknown
  }, ascii, {
    noneAscii: " (no shas)",
    noneUnicode: " (no shas to place)",
    negative: "not on this line",
    unknown: "unknown",
    positive: "on this line"
  });
}

// src/core/sign-record.ts
import { execFileSync as execFileSync3 } from "child_process";
var SIGN_TIMEOUT_MS = 1e4;
function gitSignProbe(cwd) {
  return (sha) => {
    try {
      execFileSync3("git", ["-C", cwd, "cat-file", "-e", sha], { stdio: "ignore", timeout: SIGN_TIMEOUT_MS });
    } catch {
      return "unknown";
    }
    try {
      execFileSync3("git", ["-C", cwd, "verify-commit", sha], { stdio: "ignore", timeout: SIGN_TIMEOUT_MS });
      return true;
    } catch (error) {
      const status = error?.status;
      return typeof status === "number" ? false : "unknown";
    }
  };
}
function signRecord(goal, probe) {
  const swept = sweepRecordMentions(goal, probe, "verified", "unverified");
  return {
    checks: swept.checks,
    unique: swept.unique,
    mentions: swept.mentions,
    verified: swept.positive,
    unverified: swept.negative,
    unknown: swept.unknown
  };
}
function signReportMarkdown(goal, sign, nowMs, directory) {
  return renderRecordReport(goal, sign, {
    title: "# /loop record signatures",
    columnHeader: "under seal",
    countsLine: `- Under seal (git verified): ${sign.verified} \xB7 not under seal: ${sign.unverified} \xB7 unknown: ${sign.unknown}`,
    footer: "A signature attests integrity only as strongly as the key and the trust configured at the probed directory \u2014 git decides by its own rules. `verified` means git's configured rules accepted the commit's signature, nothing more, nothing less. Anything else \u2014 an unsigned commit, an expired or untrusted key, a bad signature \u2014 is `not under seal`, never proof of forgery; most commits are unsigned, and git's thresholds differ across machines and time. An unresolvable object has no signature to judge and reads `unknown`, never `not under seal`. Unknown means git could not answer (no binary, not a repository, unparseable sha, timed out) \u2014 never counted as \u201Cno\u201D. Existence is not ancestry, ancestry is not content, content is not intent \u2014 the EC and ED reports are the other halves, and none substitutes for another. This report asks one question, per sha, of the repository at the directory named above, at generation time \u2014 it says nothing about the key's origin, the author's intent, the commit's content, or the working tree's cleanliness.",
    positive: "verified",
    negative: "unverified"
  }, nowMs, directory);
}
function signSummaryLine(sign) {
  return recordSummaryLine({
    unique: sign.unique,
    positive: sign.verified,
    negative: sign.unverified,
    unknown: sign.unknown
  }, {
    none: "record quotes no shas to attest",
    success: (v) => `record under seal: ${v.positive} of ${v.unique} shas verify`,
    failure: (v) => `record not under seal: ${v.negative} of ${v.unique} shas do not verify`,
    unknown: (v) => `record unverifiable: ${v.unknown} of ${v.unique} shas could not be attested`
  });
}
function signAckSegment(sign, ascii) {
  return recordAckSegment({
    unique: sign.unique,
    positive: sign.verified,
    negative: sign.unverified,
    unknown: sign.unknown
  }, ascii, {
    noneAscii: " (no shas)",
    noneUnicode: " (no shas to attest)",
    negative: "unsigned",
    unknown: "unknown",
    positive: "signed"
  });
}

// src/core/dossier-seal.ts
import { resolve as resolve2 } from "path";

// src/core/dossier-export.ts
import { resolve } from "path";
var MAX_EXPORT_ATTEMPTS = 100;
var dossierExportName = (nowMs, attempt = 0) => artifactName("dossier", nowMs, attempt);
function exportLoopDossier(goal, nowMs, dir) {
  const content = buildLoopDossier(goal, nowMs);
  const targetDir = resolve(dir);
  const bytes = Buffer.byteLength(content, "utf8");
  const { path, attempts } = uniquePath(targetDir, (attempt) => dossierExportName(nowMs, attempt), content, "dossier", MAX_EXPORT_ATTEMPTS);
  return { path, bytes, attempts };
}

// src/core/dossier-seal.ts
var sealedDossierName = (nowMs, attempt = 0) => artifactName("dossier-sealed", nowMs, attempt);
var { verifyCell: verifyCell2, reachCell, signCell } = recordCellHelpers();
var cleanShaCount = (verification, reach, sign) => {
  const reachStatus = new Map(reach.checks.map((c) => [c.sha, c.status]));
  const signStatus = new Map(sign.checks.map((c) => [c.sha, c.status]));
  let clean = 0;
  for (const check of verification.checks) {
    if (check.status === "present" && reachStatus.get(check.sha) === "ancestor" && signStatus.get(check.sha) === "verified") {
      clean += 1;
    }
  }
  return clean;
};
function attestationAppendix(_goal, verification, reach, sign, nowMs, directory) {
  const stamp = stampOf(nowMs);
  const lines = [
    "## Attestation (freshly probed at seal time)",
    "",
    `_The bookkeeping above is the record's own and was not re-verified; it renders what the record holds, nothing more. The shas the record quotes were re-probed here, fresh, against \`${directory}\`, at ${stamp}: existence (the object store), ancestry (this line), and the seal (git's signature check). \`unknown\` means git could not answer and is never counted as a pass or a fail. No question substitutes for another._`,
    ""
  ];
  const droppedLoop = _goal.loopHistoryDropped ?? 0;
  const droppedVerdicts = _goal.historyDropped ?? 0;
  if (droppedLoop > 0 || droppedVerdicts > 0) {
    const bits = [];
    if (droppedLoop > 0)
      bits.push(`${droppedLoop} earlier iteration record${droppedLoop === 1 ? "" : "s"}`);
    if (droppedVerdicts > 0)
      bits.push(`${droppedVerdicts} earlier verdict${droppedVerdicts === 1 ? "" : "s"}`);
    lines.push(`_${bits.join(" and ")} dropped by the retention caps; the shas they quoted are not re-probed here and are never implied held._`, "");
  }
  if (verification.unique === 0) {
    lines.push("The record quotes no sha \u2014 there is nothing to seal. An unshaded record cannot be re-probed, and none is claimed.", "");
    return lines;
  }
  const reachStatus = new Map(reach.checks.map((c) => [c.sha, c.status]));
  const signStatus = new Map(sign.checks.map((c) => [c.sha, c.status]));
  lines.push("| sha | iterations | exists | on this line | under seal |", "| --- | --- | --- | --- | --- |");
  for (const check of verification.checks) {
    lines.push(`| ${check.shortSha} | ${iterationList(check.iterations)} | ${verifyCell2(check.status)} | ${reachCell(reachStatus.get(check.sha) ?? "unknown")} | ${signCell(signStatus.get(check.sha) ?? "unknown")} |`);
  }
  const clean = cleanShaCount(verification, reach, sign);
  lines.push("", `- Existence: ${verification.present} of ${verification.unique} shas resolve (${verification.unknown} unknown \u2014 never counted as present)`, `- Ancestry: ${reach.ancestors} of ${reach.unique} shas on this line (${reach.unknown} unknown)`, `- Seal: ${sign.verified} of ${sign.unique} shas under seal (${sign.unverified} not under seal \u2014 not an accusation; ${sign.unknown} unknown)`, `- All three: ${clean} of ${verification.unique} shas clean (present \xB7 on this line \xB7 under seal)`, "", "A clean row is the strongest thing this appendix can say: the object resolves, it belongs to this line, and git verified a signature on it at seal time. Anything short of that is not an accusation \u2014 existence is not ancestry, ancestry is not the seal, and most commits are unsigned. The loop that produced this record may be running right now; this file is a snapshot of its receipts at the moment it was written, and the stamp above travels with it.", "");
  return lines;
}
function sealRecord(goal, directory, nowMs, probes = {}) {
  const verifyProbe = probes.verify ?? gitCatFileProbe(directory);
  const reachProbe = probes.reach ?? gitAncestorProbe(directory);
  const signProbe = probes.sign ?? gitSignProbe(directory);
  const verification = verifyRecord(goal, verifyProbe);
  const reach = reachRecord(goal, reachProbe);
  const sign = signRecord(goal, signProbe);
  const clean = cleanShaCount(verification, reach, sign);
  const base = buildLoopDossier(goal, nowMs);
  const appendix = attestationAppendix(goal, verification, reach, sign, nowMs, directory);
  const markdown = `${base}

${appendix.join(`
`)}`;
  return { markdown, verification, reach, sign, unique: verification.unique, clean };
}
function exportSealedDossier(goal, nowMs, dir, probes = {}) {
  const targetDir = resolve2(dir);
  const seal = sealRecord(goal, targetDir, nowMs, probes);
  const bytes = Buffer.byteLength(seal.markdown, "utf8");
  const { path, attempts } = uniquePath(targetDir, (attempt) => sealedDossierName(nowMs, attempt), seal.markdown, "sealed-dossier", MAX_EXPORT_ATTEMPTS);
  return {
    path,
    bytes,
    attempts,
    unique: seal.unique,
    clean: seal.clean,
    verification: seal.verification,
    reach: seal.reach,
    sign: seal.sign
  };
}
function sealSummaryLine(seal) {
  if (seal.unique === 0)
    return "record quotes no shas to seal";
  const hard = seal.verification.missing + seal.reach.unreached + seal.sign.unverified;
  const unknown = seal.verification.unknown + seal.reach.unknown + seal.sign.unknown;
  if (hard === 0 && unknown === 0)
    return `record sealed: ${seal.clean} of ${seal.unique} shas pass all three checks`;
  if (hard > 0)
    return `record sealed with gaps: ${seal.clean} of ${seal.unique} shas pass all three checks`;
  return `record sealed, unverifiable: ${unknown} of ${3 * seal.unique} checks could not answer`;
}
function sealAckSegment(seal, ascii) {
  const ok = ascii ? "+" : "\u2713";
  const bad = ascii ? "-" : "\u2717";
  if (seal.unique === 0)
    return ascii ? " (no shas)" : " (no shas to seal)";
  const hard = seal.verification.missing + seal.reach.unreached + seal.sign.unverified;
  if (hard > 0)
    return ` (${bad} ${seal.clean} of ${seal.unique} sealed)`;
  if (seal.clean < seal.unique)
    return ` (! ${seal.clean} of ${seal.unique} sealed)`;
  return ` (${ok} ${seal.clean}/${seal.unique} sealed)`;
}

// src/tui/history/index.tsx
import { createElement as _$createElement2, setProp as _$setProp2, insert as _$insert2, effect as _$effect2, memo as _$memo2, insertNode as _$insertNode, createComponent as _$createComponent, createTextNode as _$createTextNode } from "@opentui/solid";
import { TextAttributes as TextAttributes2 } from "@opentui/core";
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";

// src/core/attestation.ts
var quoteSha = (sha) => {
  if (typeof sha !== "string")
    return;
  const trimmed = sha.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 7) : undefined;
};
function iterationAttestation(entry, durationMs) {
  const turns = nonNegative(entry.turns);
  const tools = nonNegative(entry.toolCalls);
  const parts = [`v${entry.version} \xB7 met`, `${turns} turn${turns === 1 ? "" : "s"}`, `${tools} tool${tools === 1 ? "" : "s"}`];
  if (Number.isFinite(durationMs) && durationMs > 0)
    parts.push(formatDuration(durationMs));
  if (tools === 0)
    parts.push("already satisfied at HEAD");
  const sha = quoteSha(entry.sha);
  if (sha)
    parts.push(sha);
  const cost = entry.spend?.cost;
  if (cost !== undefined && Number.isFinite(cost) && cost > 0)
    parts.push(formatCost(cost));
  return parts.join(" \xB7 ");
}
function finalTallyLine(status, totals) {
  const iterations = nonNegative(totals.iterations);
  const turns = nonNegative(totals.turns);
  const tools = nonNegative(totals.tools);
  let line = `loop ${status} \xB7 ${iterations} iteration${iterations === 1 ? "" : "s"} \xB7 ${turns} turn${turns === 1 ? "" : "s"} \xB7 ${tools} tool${tools === 1 ? "" : "s"} \xB7 ${formatDurationCoarse(nonNegative(totals.spanMs))} wall`;
  if (totals.spend) {
    line += totals.spend.measured === iterations ? ` \xB7 ${formatCost(totals.spend.total)}` : ` \xB7 ${formatCost(totals.spend.total)} across ${totals.spend.measured}/${iterations} measured`;
  }
  return line;
}

// src/affordance.tsx
import { createElement as _$createElement, setProp as _$setProp, memo as _$memo, insert as _$insert, effect as _$effect } from "@opentui/solid";
import { TextAttributes } from "@opentui/core";
var Affordance = (props) => {
  const ack = () => props.ack ?? null;
  const lit = () => props.hovered || ack() !== null;
  return (() => {
    var _el$ = _$createElement("text");
    _$setProp(_el$, "wrapMode", "none");
    _$setProp(_el$, "flexShrink", 0);
    _$insert(_el$, () => ack() ?? props.verb);
    _$effect((_p$) => {
      var _v$ = props.width ?? 8, _v$2 = lit() ? props.theme.text.base : props.theme.text.faint, _v$3 = props.mono() && props.hovered && ack() === null ? TextAttributes.BOLD : undefined;
      _v$ !== _p$.e && (_p$.e = _$setProp(_el$, "width", _v$, _p$.e));
      _v$2 !== _p$.t && (_p$.t = _$setProp(_el$, "fg", _v$2, _p$.t));
      _v$3 !== _p$.a && (_p$.a = _$setProp(_el$, "attributes", _v$3, _p$.a));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined
    });
    return _el$;
  })();
};

// src/tui-constants.ts
var COPY_ACK_MS = 1600;
var SWEEP_ACK_MS = 2400;
var TOAST_DIALOG_ERROR_MS = 30000;
var TOAST_ERROR_MS = 5000;
var TOAST_EXPORT_MS = 5000;
var TOAST_WARNING_MS = 8000;
var TOAST_NOTICE_MS = 4000;
var TOAST_ACTION_MS = 6000;
var TOAST_COPY_MS = 3000;

// src/tui/history/index.tsx
var verdictRowKey = (entry, index) => `${entry.at}:${index}`;
var SUMMARY_MAX = 400;
var WHY_LIMIT = 3;
var WHY_REASON_MAX = 400;
var RAIL_VISIBLE = 4;
var label = (theme, text) => (() => {
  var _el$ = _$createElement2("text");
  _$setProp2(_el$, "flexShrink", 0);
  _$setProp2(_el$, "width", LABEL);
  _$insert2(_el$, text);
  _$effect2((_$p) => _$setProp2(_el$, "fg", theme.text.faint, _$p));
  return _el$;
})();
var RailSummary = (props) => {
  const ascii = () => props.ascii?.() === true || motionDisabled(process.env);
  const [hovered, setHovered] = createSignal(false);
  const copy = () => {
    if (!props.onCopy)
      return;
    try {
      props.onCopy(props.text);
    } catch {}
  };
  return (() => {
    var _el$2 = _$createElement2("box"), _el$3 = _$createElement2("text"), _el$4 = _$createElement2("text");
    _$insertNode(_el$2, _el$3);
    _$insertNode(_el$2, _el$4);
    _$setProp2(_el$2, "flexDirection", "row");
    _$setProp2(_el$2, "gap", 2);
    _$setProp2(_el$2, "onMouseOver", () => setHovered(true));
    _$setProp2(_el$2, "onMouseOut", () => setHovered(false));
    _$setProp2(_el$3, "flexShrink", 0);
    _$setProp2(_el$3, "width", LABEL);
    _$insert2(_el$3, () => ascii() ? "|" : "\u2502");
    _$setProp2(_el$4, "wrapMode", "word");
    _$setProp2(_el$4, "flexGrow", 1);
    _$insert2(_el$4, () => `${ascii() ? "|" : "\u2502"} ${truncate(props.text, SUMMARY_MAX, ascii() ? "..." : "\u2026")}`);
    _$insert2(_el$2, (() => {
      var _c$ = _$memo2(() => !!props.onCopy);
      return () => _c$() ? _$createComponent(Affordance, {
        get theme() {
          return props.theme;
        },
        get mono() {
          return props.mono ?? (() => false);
        },
        verb: "copy",
        get hovered() {
          return hovered();
        },
        get ack() {
          return _$memo2(() => !!props.copied?.())() ? ascii() ? "+ copied" : "\u2713 copied" : null;
        }
      }) : null;
    })(), null);
    _$effect2((_p$) => {
      var _v$ = props.onCopy ? (event) => {
        if (event.button !== 0)
          return;
        event.stopPropagation();
        copy();
      } : undefined, _v$2 = props.theme.text.faint, _v$3 = props.theme.text.faint;
      _v$ !== _p$.e && (_p$.e = _$setProp2(_el$2, "onMouseUp", _v$, _p$.e));
      _v$2 !== _p$.t && (_p$.t = _$setProp2(_el$3, "fg", _v$2, _p$.t));
      _v$3 !== _p$.a && (_p$.a = _$setProp2(_el$4, "fg", _v$3, _p$.a));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined
    });
    return _el$2;
  })();
};
var LoopSection = (props) => {
  const theme = () => props.theme;
  const mono = () => props.mono === true;
  const ascii = () => motionDisabled(process.env) || mono();
  const [copiedVersion, setCopiedVersion] = createSignal(null);
  let copiedTimer;
  onCleanup(() => {
    if (copiedTimer)
      clearTimeout(copiedTimer);
  });
  const copySummary = (summary, version) => {
    if (!props.onCopySummary)
      return;
    try {
      props.onCopySummary(summary, version);
      setCopiedVersion(version);
      if (copiedTimer)
        clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopiedVersion(null), COPY_ACK_MS);
    } catch {}
  };
  const history = () => props.goal.loopHistory ?? [];
  const done = () => completedIterationCount(props.goal);
  const retained = () => history().length;
  const dropped = () => props.goal.loopHistoryDropped ?? 0;
  const [localShowAll, setLocalShowAll] = createSignal(false);
  const showAll = () => props.expanded?.() ?? localShowAll();
  const toggleShowAll = () => {
    if (props.onToggleExpanded) {
      props.onToggleExpanded();
      return;
    }
    setLocalShowAll((v) => !v);
  };
  const [attestHover, setAttestHover] = createSignal(null);
  const [railFoldHovered, setRailFoldHovered] = createSignal(false);
  const [attestCopied, setAttestCopied] = createSignal(null);
  const [tallyHover, setTallyHover] = createSignal(false);
  const [tallyCopied, setTallyCopied] = createSignal(false);
  let quoteTimer;
  onCleanup(() => {
    if (quoteTimer)
      clearTimeout(quoteTimer);
  });
  const ackQuote = (arm) => {
    arm();
    if (quoteTimer)
      clearTimeout(quoteTimer);
    quoteTimer = setTimeout(() => {
      setAttestCopied(null);
      setTallyCopied(false);
    }, COPY_ACK_MS);
  };
  const copyAttestation = (entry, durationMs) => {
    if (!props.onCopyAttestation)
      return;
    try {
      props.onCopyAttestation(iterationAttestation(entry, durationMs));
      ackQuote(() => setAttestCopied(entry.version));
    } catch {}
  };
  const copyTally = (line) => {
    if (!props.onCopyTally)
      return;
    try {
      props.onCopyTally(line);
      ackQuote(() => setTallyCopied(true));
    } catch {}
  };
  const hiddenCount = () => showAll() ? 0 : Math.max(0, retained() - RAIL_VISIBLE);
  const visibleHistory = () => showAll() ? history() : history().slice(-RAIL_VISIBLE);
  const railOffset = () => Math.max(0, retained() - visibleHistory().length);
  const max = () => props.goal.loopMaxLoops;
  const current = () => Math.max(1, props.goal.loopIteration ?? done() + 1);
  const bar = () => renderBar(done(), max(), BAR_CELLS, ascii());
  const filledBarText = () => bar().text.slice(0, bar().filled);
  const emptyBarText = () => bar().text.slice(bar().filled);
  const durations = () => iterationDurations(history(), props.goal.setAt);
  const shares = () => durationShares(durations());
  const shareSuffix = (index) => shares()[index] === undefined ? "" : ` \xB7 ${shares()[index]}% of wall`;
  const pace = () => paceEstimate(durations(), max());
  const mixes = createMemo(() => iterationVerdictMix(props.goal.history ?? [], history(), props.goal.setAt));
  const spark = () => contextSparkline(history(), ascii());
  const mixSuffix = (index) => {
    const mix = mixes()[index];
    if (!mix)
      return "";
    return ascii() ? ` \xB7 ${mix.met}+ ${mix.not_met}x${mix.impossible > 0 ? ` ${mix.impossible}!` : ""}` : ` \xB7 ${mix.met}\u2713 ${mix.not_met}\u2717${mix.impossible > 0 ? ` ${mix.impossible}\u2298` : ""}`;
  };
  const endedSuffix = (entry) => ` \xB7 ended ${relativeTime(entry.endedAt, nowMs())} at ${localTime(entry.endedAt)}`;
  const paused = () => props.goal.status === "paused";
  const stateWord = () => {
    const s = props.goal.status;
    if (s === "paused")
      return "paused";
    if (s !== "active")
      return s;
    return activityWord(props.goal);
  };
  const nowMs = () => props.nowMs?.() ?? Date.now();
  const iterVerdict = () => currentIterationVerdict(props.goal.history ?? [], history(), props.goal.setAt);
  const turnsSince = () => {
    const v = iterVerdict();
    return v ? turnsSinceVerdict(props.goal.turns, v.turn) : 0;
  };
  const streakSuffix = () => {
    const s = verdictStreak(props.goal.history ?? []);
    return s.count >= 2 && s.verdict ? ` \xB7 ${s.count}x ${s.verdict.replace("_", " ")} in a row` : "";
  };
  const lastVerdictSuffix = () => {
    const entry = iterVerdict();
    if (!entry)
      return "";
    const since = turnsSince();
    return `   last ${verdictEntryGlyph(entry, ascii())} ${since === 0 ? "this turn" : `${since} turn${since === 1 ? "" : "s"} since`}`;
  };
  const isTerminal = () => props.goal.status === "achieved" || props.goal.status === "impossible" || props.goal.status === "cleared" || props.goal.status === "failed";
  const capReached = () => {
    const limit = max();
    return typeof limit === "number" && Number.isFinite(limit) && done() >= limit;
  };
  const livePace = () => isTerminal() ? undefined : pace();
  const finished = () => history().length > 0 && (isTerminal() || capReached());
  const totals = () => loopTotals(history(), props.goal.setAt);
  const finalGlyph = () => ascii() ? props.goal.status === "achieved" ? "+" : props.goal.status === "impossible" ? "!" : "x" : props.goal.status === "achieved" ? "\u2713" : props.goal.status === "impossible" ? "\u2298" : "\u2717";
  const finalColor = () => mono() ? props.goal.status === "achieved" || props.goal.status === "impossible" ? theme().text.base : theme().text.faint : props.goal.status === "achieved" ? theme().text.feedback.info.base : props.goal.status === "impossible" ? theme().text.feedback.warning.base : theme().text.faint;
  const nowColor = () => {
    const s = props.goal.status;
    if (mono())
      return s === "paused" || s === "impossible" || s === "active" ? theme().text.base : theme().text.faint;
    if (s === "paused" || s === "impossible")
      return theme().text.feedback.warning.base;
    if (s === "active")
      return isRetryStuck(props.goal) ? theme().text.feedback.warning.base : theme().text.feedback.info.base;
    return theme().text.faint;
  };
  return (() => {
    var _el$5 = _$createElement2("box"), _el$6 = _$createElement2("box"), _el$7 = _$createElement2("text"), _el$8 = _$createElement2("box"), _el$1 = _$createElement2("box"), _el$10 = _$createElement2("text");
    _$insertNode(_el$5, _el$6);
    _$insertNode(_el$5, _el$1);
    _$setProp2(_el$5, "flexDirection", "column");
    _$setProp2(_el$5, "gap", 0);
    _$insertNode(_el$6, _el$7);
    _$insertNode(_el$6, _el$8);
    _$setProp2(_el$6, "flexDirection", "row");
    _$setProp2(_el$6, "gap", 2);
    _$insert2(_el$6, () => label(theme(), "loop"), _el$7);
    _$setProp2(_el$7, "wrapMode", "none");
    _$insert2(_el$7, () => barCaption(current(), max(), done()));
    _$setProp2(_el$8, "flexDirection", "row");
    _$setProp2(_el$8, "flexShrink", 0);
    _$insert2(_el$8, _$createComponent(Show, {
      get when() {
        return bar().filled > 0;
      },
      get children() {
        var _el$9 = _$createElement2("text");
        _$setProp2(_el$9, "wrapMode", "none");
        _$insert2(_el$9, filledBarText);
        _$effect2((_$p) => _$setProp2(_el$9, "fg", mono() ? theme().text.base : theme().text.feedback.info.base, _$p));
        return _el$9;
      }
    }), null);
    _$insert2(_el$8, _$createComponent(Show, {
      get when() {
        return BAR_CELLS - bar().filled > 0;
      },
      get children() {
        var _el$0 = _$createElement2("text");
        _$setProp2(_el$0, "wrapMode", "none");
        _$insert2(_el$0, emptyBarText);
        _$effect2((_$p) => _$setProp2(_el$0, "fg", theme().text.faint, _$p));
        return _el$0;
      }
    }), null);
    _$insert2(_el$5, _$createComponent(Show, {
      get when() {
        return livePace();
      },
      children: (estimate) => (() => {
        var _el$23 = _$createElement2("box"), _el$24 = _$createElement2("text");
        _$insertNode(_el$23, _el$24);
        _$setProp2(_el$23, "flexDirection", "row");
        _$setProp2(_el$23, "gap", 2);
        _$insert2(_el$23, () => label(theme(), "pace"), _el$24);
        _$setProp2(_el$24, "wrapMode", "none");
        _$insert2(_el$24, () => `~${formatDurationCoarse(estimate().perIteration)}/iteration \xB7 ~${formatDurationCoarse(estimate().remaining)} left at this pace`);
        _$effect2((_$p) => _$setProp2(_el$24, "fg", theme().text.faint, _$p));
        return _el$23;
      })()
    }), _el$1);
    _$insertNode(_el$1, _el$10);
    _$setProp2(_el$1, "flexDirection", "row");
    _$setProp2(_el$1, "gap", 2);
    _$insert2(_el$1, () => label(theme(), "objective"), _el$10);
    _$setProp2(_el$10, "wrapMode", "word");
    _$setProp2(_el$10, "flexGrow", 1);
    _$insert2(_el$10, () => props.goal.loopObjective ?? "?");
    _$insert2(_el$5, _$createComponent(Show, {
      get when() {
        return props.goal.loopCompact;
      },
      children: (compact) => {
        const c = compact();
        const pending = () => c.landedAt === undefined;
        const age = () => formatDuration(nowMs() - (c.landedAt ?? c.requestedAt));
        return (() => {
          var _el$25 = _$createElement2("box"), _el$26 = _$createElement2("text");
          _$insertNode(_el$25, _el$26);
          _$setProp2(_el$25, "flexDirection", "row");
          _$setProp2(_el$25, "gap", 2);
          _$insert2(_el$25, () => label(theme(), "compact"), _el$26);
          _$setProp2(_el$26, "wrapMode", "none");
          _$insert2(_el$26, (() => {
            var _c$4 = _$memo2(() => !!pending());
            return () => _c$4() ? `pending ${age()} \xB7 miss ${c.misses}/${COMPACT_MISS_CAP}${c.estimatedTokens !== undefined ? ` \xB7 ~${formatTokens(c.estimatedTokens)} at request` : ""}` : `landed ${age()} ago`;
          })());
          _$effect2((_$p) => _$setProp2(_el$26, "fg", mono() ? theme().text.base : pending() ? theme().text.feedback.warning.base : theme().text.feedback.info.base, _$p));
          return _el$25;
        })();
      }
    }), null);
    _$insert2(_el$5, _$createComponent(Show, {
      get when() {
        return spark();
      },
      children: (s) => (() => {
        var _el$27 = _$createElement2("box"), _el$28 = _$createElement2("text"), _el$29 = _$createElement2("text");
        _$insertNode(_el$27, _el$28);
        _$insertNode(_el$27, _el$29);
        _$setProp2(_el$27, "flexDirection", "row");
        _$setProp2(_el$27, "gap", 2);
        _$insert2(_el$27, () => label(theme(), "context"), _el$28);
        _$setProp2(_el$28, "wrapMode", "none");
        _$setProp2(_el$28, "flexShrink", 0);
        _$insert2(_el$28, () => s().bars);
        _$setProp2(_el$29, "wrapMode", "none");
        _$insert2(_el$29, () => `~${formatTokens(s().peak)} peak \xB7 arm sizes, oldest${ascii() ? "->" : "\u2192"}newest`);
        _$effect2((_p$) => {
          var _v$19 = theme().text.base, _v$20 = theme().text.faint;
          _v$19 !== _p$.e && (_p$.e = _$setProp2(_el$28, "fg", _v$19, _p$.e));
          _v$20 !== _p$.t && (_p$.t = _$setProp2(_el$29, "fg", _v$20, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$27;
      })()
    }), null);
    _$insert2(_el$5, _$createComponent(Show, {
      get when() {
        return dropped() > 0;
      },
      get children() {
        var _el$11 = _$createElement2("box"), _el$12 = _$createElement2("text"), _el$13 = _$createElement2("text");
        _$insertNode(_el$11, _el$12);
        _$insertNode(_el$11, _el$13);
        _$setProp2(_el$11, "flexDirection", "row");
        _$setProp2(_el$11, "gap", 2);
        _$setProp2(_el$12, "flexShrink", 0);
        _$setProp2(_el$12, "width", LABEL);
        _$insert2(_el$12, () => ascii() ? "..." : "\u2026");
        _$setProp2(_el$13, "wrapMode", "none");
        _$insert2(_el$13, () => `${dropped()} older iteration${dropped() === 1 ? "" : "s"} dropped from the record (retention cap)`);
        _$effect2((_p$) => {
          var _v$4 = theme().text.faint, _v$5 = theme().text.faint;
          _v$4 !== _p$.e && (_p$.e = _$setProp2(_el$12, "fg", _v$4, _p$.e));
          _v$5 !== _p$.t && (_p$.t = _$setProp2(_el$13, "fg", _v$5, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$11;
      }
    }), null);
    _$insert2(_el$5, _$createComponent(Show, {
      get when() {
        return retained() > RAIL_VISIBLE;
      },
      get children() {
        var _el$14 = _$createElement2("box"), _el$15 = _$createElement2("text"), _el$16 = _$createElement2("text");
        _$insertNode(_el$14, _el$15);
        _$insertNode(_el$14, _el$16);
        _$setProp2(_el$14, "flexDirection", "row");
        _$setProp2(_el$14, "gap", 2);
        _$setProp2(_el$14, "onMouseUp", (event) => {
          if (event.button !== 0)
            return;
          event.stopPropagation();
          toggleShowAll();
        });
        _$setProp2(_el$14, "onMouseOver", () => setRailFoldHovered(true));
        _$setProp2(_el$14, "onMouseOut", () => setRailFoldHovered(false));
        _$setProp2(_el$15, "flexShrink", 0);
        _$setProp2(_el$15, "width", LABEL);
        _$insert2(_el$15, () => ascii() ? "..." : "\u2026");
        _$setProp2(_el$16, "wrapMode", "none");
        _$insert2(_el$16, (() => {
          var _c$2 = _$memo2(() => !!showAll());
          return () => _c$2() ? "show recent only" : `${hiddenCount()} older iteration${hiddenCount() === 1 ? "" : "s"} \xB7 click or press x`;
        })());
        _$insert2(_el$14, _$createComponent(Affordance, {
          get theme() {
            return theme();
          },
          mono,
          verb: "click \xB7 x",
          get hovered() {
            return railFoldHovered();
          },
          width: 9
        }), null);
        _$effect2((_p$) => {
          var _v$6 = theme().text.faint, _v$7 = theme().text.faint;
          _v$6 !== _p$.e && (_p$.e = _$setProp2(_el$15, "fg", _v$6, _p$.e));
          _v$7 !== _p$.t && (_p$.t = _$setProp2(_el$16, "fg", _v$7, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$14;
      }
    }), null);
    _$insert2(_el$5, _$createComponent(For, {
      get each() {
        return visibleHistory();
      },
      children: (entry, index) => {
        const fullIndex = () => railOffset() + index();
        const zeroTools = entry.toolCalls === 0;
        const rowColor = zeroTools ? mono() ? theme().text.base : theme().text.muted : theme().text.base;
        const attestDuration = durations()[fullIndex()] ?? 0;
        const attestInteractive = props.onCopyAttestation !== undefined;
        const attestHovered = attestHover() === entry.version;
        return (() => {
          var _el$30 = _$createElement2("box"), _el$31 = _$createElement2("box"), _el$32 = _$createElement2("text"), _el$33 = _$createElement2("text");
          _$insertNode(_el$30, _el$31);
          _$setProp2(_el$30, "flexDirection", "column");
          _$insertNode(_el$31, _el$32);
          _$insertNode(_el$31, _el$33);
          _$setProp2(_el$31, "flexDirection", "row");
          _$setProp2(_el$31, "gap", 2);
          _$setProp2(_el$31, "onMouseUp", attestInteractive ? (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            copyAttestation(entry, attestDuration);
          } : undefined);
          _$setProp2(_el$31, "onMouseOver", attestInteractive ? () => setAttestHover(entry.version) : undefined);
          _$setProp2(_el$31, "onMouseOut", attestInteractive ? () => setAttestHover(null) : undefined);
          _$insert2(_el$31, () => label(theme(), `v${entry.version}`), _el$32);
          _$setProp2(_el$32, "wrapMode", "none");
          _$setProp2(_el$32, "flexShrink", 0);
          _$insert2(_el$32, () => zeroTools ? ascii() ? "." : "\u25CB" : ascii() ? "+" : "\u2713");
          _$setProp2(_el$33, "wrapMode", "word");
          _$setProp2(_el$33, "flexGrow", 1);
          _$setProp2(_el$33, "fg", rowColor);
          _$insert2(_el$33, () => `met \xB7 ${entry.turns} turn${entry.turns === 1 ? "" : "s"} \xB7 ${entry.toolCalls} tool${entry.toolCalls === 1 ? "" : "s"} \xB7 ${formatDuration(attestDuration)}${zeroTools ? " \xB7 no tools \xB7 already satisfied at HEAD" : ""}${mixSuffix(fullIndex())}${endedSuffix(entry)}${shareSuffix(fullIndex())}${shaSuffix(entry)}${spendSuffix(entry)}`);
          _$insert2(_el$31, attestInteractive ? _$createComponent(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "copy",
            hovered: attestHovered,
            get ack() {
              return _$memo2(() => attestCopied() === entry.version)() ? ascii() ? "+ copied" : "\u2713 copied" : null;
            }
          }) : null, null);
          _$insert2(_el$30, _$createComponent(Show, {
            get when() {
              return entry.summary.trim().length > 0;
            },
            get children() {
              return _$createComponent(RailSummary, {
                get theme() {
                  return theme();
                },
                get text() {
                  return entry.summary;
                },
                get onCopy() {
                  return props.onCopySummary ? (text) => copySummary(text, entry.version) : undefined;
                },
                copied: () => copiedVersion() === entry.version,
                ascii,
                mono
              });
            }
          }), null);
          _$effect2((_$p) => _$setProp2(_el$32, "fg", verdictEntryAccentColor(theme(), {
            verdict: "met",
            toolCalls: entry.toolCalls
          }, mono()), _$p));
          return _el$30;
        })();
      }
    }), null);
    _$insert2(_el$5, _$createComponent(Show, {
      get when() {
        return !finished();
      },
      get children() {
        var _el$17 = _$createElement2("box"), _el$18 = _$createElement2("text"), _el$19 = _$createElement2("text");
        _$insertNode(_el$17, _el$18);
        _$insertNode(_el$17, _el$19);
        _$setProp2(_el$17, "flexDirection", "row");
        _$setProp2(_el$17, "gap", 2);
        _$insert2(_el$17, () => label(theme(), "now"), _el$18);
        _$setProp2(_el$18, "wrapMode", "none");
        _$setProp2(_el$18, "flexShrink", 0);
        _$insert2(_el$18, () => goalGlyph(ascii()));
        _$setProp2(_el$19, "wrapMode", "word");
        _$setProp2(_el$19, "flexGrow", 1);
        _$insert2(_el$19, () => `v${current()} \xB7 ${stateWord()} \xB7 ${props.goal.turns} turn${props.goal.turns === 1 ? "" : "s"}${paused() ? ` \xB7 ${pauseDiagnostics(props.goal.stall, props.goal.retries)}` : ""} \xB7 ${formatDurationCoarse(props.elapsedMs())} elapsed${streakSuffix()}${lastVerdictSuffix()}`);
        _$effect2((_p$) => {
          var _v$8 = nowColor(), _v$9 = TextAttributes2.BOLD, _v$0 = theme().text.base;
          _v$8 !== _p$.e && (_p$.e = _$setProp2(_el$18, "fg", _v$8, _p$.e));
          _v$9 !== _p$.t && (_p$.t = _$setProp2(_el$18, "attributes", _v$9, _p$.t));
          _v$0 !== _p$.a && (_p$.a = _$setProp2(_el$19, "fg", _v$0, _p$.a));
          return _p$;
        }, {
          e: undefined,
          t: undefined,
          a: undefined
        });
        return _el$17;
      }
    }), null);
    _$insert2(_el$5, _$createComponent(Show, {
      get when() {
        return finished();
      },
      get children() {
        var _el$20 = _$createElement2("box"), _el$21 = _$createElement2("text"), _el$22 = _$createElement2("text");
        _$insertNode(_el$20, _el$21);
        _$insertNode(_el$20, _el$22);
        _$setProp2(_el$20, "flexDirection", "row");
        _$setProp2(_el$20, "gap", 2);
        _$insert2(_el$20, () => label(theme(), "final"), _el$21);
        _$setProp2(_el$21, "wrapMode", "none");
        _$setProp2(_el$21, "flexShrink", 0);
        _$insert2(_el$21, finalGlyph);
        _$setProp2(_el$22, "wrapMode", "word");
        _$setProp2(_el$22, "flexGrow", 1);
        _$insert2(_el$22, () => finalTallyLine(props.goal.status, totals()));
        _$insert2(_el$20, (() => {
          var _c$3 = _$memo2(() => !!props.onCopyTally);
          return () => _c$3() ? _$createComponent(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "copy",
            get hovered() {
              return tallyHover();
            },
            get ack() {
              return _$memo2(() => !!tallyCopied())() ? ascii() ? "+ copied" : "\u2713 copied" : null;
            }
          }) : null;
        })(), null);
        _$effect2((_p$) => {
          var _v$1 = props.onCopyTally ? (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            copyTally(finalTallyLine(props.goal.status, totals()));
          } : undefined, _v$10 = props.onCopyTally ? () => setTallyHover(true) : undefined, _v$11 = props.onCopyTally ? () => setTallyHover(false) : undefined, _v$12 = finalColor(), _v$13 = TextAttributes2.BOLD, _v$14 = theme().text.base;
          _v$1 !== _p$.e && (_p$.e = _$setProp2(_el$20, "onMouseUp", _v$1, _p$.e));
          _v$10 !== _p$.t && (_p$.t = _$setProp2(_el$20, "onMouseOver", _v$10, _p$.t));
          _v$11 !== _p$.a && (_p$.a = _$setProp2(_el$20, "onMouseOut", _v$11, _p$.a));
          _v$12 !== _p$.o && (_p$.o = _$setProp2(_el$21, "fg", _v$12, _p$.o));
          _v$13 !== _p$.i && (_p$.i = _$setProp2(_el$21, "attributes", _v$13, _p$.i));
          _v$14 !== _p$.n && (_p$.n = _$setProp2(_el$22, "fg", _v$14, _p$.n));
          return _p$;
        }, {
          e: undefined,
          t: undefined,
          a: undefined,
          o: undefined,
          i: undefined,
          n: undefined
        });
        return _el$20;
      }
    }), null);
    _$insert2(_el$5, _$createComponent(VerdictTrail, {
      get theme() {
        return theme();
      },
      get history() {
        return props.goal.history ?? [];
      },
      get mono() {
        return mono();
      },
      ascii,
      get onCopyReason() {
        return props.onCopyReason;
      },
      nowMs,
      get dropped() {
        return props.goal.historyDropped;
      }
    }), null);
    _$effect2((_p$) => {
      var _v$15 = props.marginTop, _v$16 = theme().text.base, _v$17 = TextAttributes2.BOLD, _v$18 = theme().text.base;
      _v$15 !== _p$.e && (_p$.e = _$setProp2(_el$5, "marginTop", _v$15, _p$.e));
      _v$16 !== _p$.t && (_p$.t = _$setProp2(_el$7, "fg", _v$16, _p$.t));
      _v$17 !== _p$.a && (_p$.a = _$setProp2(_el$7, "attributes", _v$17, _p$.a));
      _v$18 !== _p$.o && (_p$.o = _$setProp2(_el$10, "fg", _v$18, _p$.o));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined,
      o: undefined
    });
    return _el$5;
  })();
};
var spendSuffix = (entry) => entry.spend && entry.spend.cost > 0 ? ` \xB7 ${formatCost(entry.spend.cost)}` : "";
var shaSuffix = (entry) => entry.sha ? ` \xB7 ${entry.sha.slice(0, 7)}` : "";
var WhyLedger = (props) => {
  const theme = () => props.theme;
  const mono = () => props.mono === true;
  const ascii = () => props.ascii?.() === true || motionDisabled(process.env);
  const [hovered, setHovered] = createSignal(null);
  const [copied, setCopied] = createSignal(null);
  let timer;
  const copy = (entry, key) => {
    if (!props.onCopyReason)
      return;
    try {
      props.onCopyReason(entry.reason);
      setCopied(key);
      if (timer)
        clearTimeout(timer);
      timer = setTimeout(() => setCopied(null), COPY_ACK_MS);
    } catch {}
  };
  onCleanup(() => {
    if (timer)
      clearTimeout(timer);
  });
  const rows = () => props.history.filter((entry) => entry.reason.trim().length > 0).slice(-WHY_LIMIT);
  const now = () => props.nowMs?.() ?? Date.now();
  const furniture = (entry) => `${entry.verdict.replace("_", " ")} \xB7 turn ${entry.turn} \xB7 ${relativeTime(entry.at, now())}${shaSuffix(entry)}${spendSuffix(entry)}`;
  return _$createComponent(Show, {
    get when() {
      return rows().length > 0;
    },
    get children() {
      return _$createComponent(For, {
        get each() {
          return rows();
        },
        children: (entry, index) => {
          const key = verdictRowKey(entry, index());
          const interactive = props.onCopyReason !== undefined;
          return (() => {
            var _el$34 = _$createElement2("box"), _el$35 = _$createElement2("box"), _el$36 = _$createElement2("text"), _el$37 = _$createElement2("text"), _el$38 = _$createElement2("box"), _el$39 = _$createElement2("box"), _el$40 = _$createElement2("text");
            _$insertNode(_el$34, _el$35);
            _$insertNode(_el$34, _el$39);
            _$setProp2(_el$34, "flexDirection", "column");
            _$setProp2(_el$34, "gap", 0);
            _$setProp2(_el$34, "onMouseUp", interactive ? (event) => {
              if (event.button !== 0)
                return;
              event.stopPropagation();
              copy(entry, key);
            } : undefined);
            _$setProp2(_el$34, "onMouseOver", interactive ? () => setHovered(key) : undefined);
            _$setProp2(_el$34, "onMouseOut", interactive ? () => setHovered(null) : undefined);
            _$insertNode(_el$35, _el$36);
            _$insertNode(_el$35, _el$37);
            _$insertNode(_el$35, _el$38);
            _$setProp2(_el$35, "flexDirection", "row");
            _$setProp2(_el$35, "gap", 2);
            _$insert2(_el$35, () => label(theme(), index() === 0 ? "why" : ""), _el$36);
            _$setProp2(_el$36, "wrapMode", "none");
            _$setProp2(_el$36, "flexShrink", 0);
            _$insert2(_el$36, () => verdictEntryGlyph(entry, ascii()));
            _$setProp2(_el$37, "wrapMode", "none");
            _$setProp2(_el$37, "flexShrink", 0);
            _$insert2(_el$37, () => furniture(entry));
            _$setProp2(_el$38, "flexGrow", 1);
            _$insert2(_el$35, interactive ? _$createComponent(Affordance, {
              get theme() {
                return theme();
              },
              mono,
              verb: "copy",
              get hovered() {
                return hovered() === key;
              },
              get ack() {
                return _$memo2(() => copied() === key)() ? ascii() ? "+ copied" : "\u2713 copied" : null;
              }
            }) : null, null);
            _$insertNode(_el$39, _el$40);
            _$setProp2(_el$39, "flexDirection", "row");
            _$setProp2(_el$39, "gap", 2);
            _$insert2(_el$39, () => label(theme(), ""), _el$40);
            _$setProp2(_el$40, "wrapMode", "word");
            _$setProp2(_el$40, "flexGrow", 1);
            _$insert2(_el$40, () => truncate(entry.reason, WHY_REASON_MAX, ascii() ? "..." : "\u2026"));
            _$effect2((_p$) => {
              var _v$21 = verdictEntryAccentColor(theme(), entry, mono()), _v$22 = TextAttributes2.BOLD, _v$23 = theme().text.muted, _v$24 = theme().text.base;
              _v$21 !== _p$.e && (_p$.e = _$setProp2(_el$36, "fg", _v$21, _p$.e));
              _v$22 !== _p$.t && (_p$.t = _$setProp2(_el$36, "attributes", _v$22, _p$.t));
              _v$23 !== _p$.a && (_p$.a = _$setProp2(_el$37, "fg", _v$23, _p$.a));
              _v$24 !== _p$.o && (_p$.o = _$setProp2(_el$40, "fg", _v$24, _p$.o));
              return _p$;
            }, {
              e: undefined,
              t: undefined,
              a: undefined,
              o: undefined
            });
            return _el$34;
          })();
        }
      });
    }
  });
};
var VerdictTrail = (props) => {
  const mono = () => props.mono === true;
  const ascii = () => props.ascii?.() === true || motionDisabled(process.env);
  const dropped = () => props.dropped ?? 0;
  const trail = () => trailWindow(props.history, 24);
  const total = () => trail().total + dropped();
  const [copiedTurn, setCopiedTurn] = createSignal(null);
  let copiedTimer;
  onCleanup(() => {
    if (copiedTimer)
      clearTimeout(copiedTimer);
  });
  const interactive = () => props.onCopyReason !== undefined;
  const copyAt = (entry) => {
    if (!props.onCopyReason || entry.reason.trim().length === 0)
      return;
    try {
      props.onCopyReason(entry.reason);
      setCopiedTurn(entry.turn);
      if (copiedTimer)
        clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => setCopiedTurn(null), COPY_ACK_MS);
    } catch {}
  };
  const copyHint = (entry) => entry.reason.trim().length > 0;
  return _$createComponent(Show, {
    get when() {
      return trail().shown.length > 0;
    },
    get children() {
      var _el$41 = _$createElement2("box"), _el$42 = _$createElement2("box"), _el$43 = _$createElement2("box"), _el$44 = _$createElement2("text"), _el$45 = _$createTextNode(` `), _el$46 = _$createTextNode(` of `), _el$47 = _$createTextNode(` verdict`);
      _$insertNode(_el$41, _el$42);
      _$setProp2(_el$41, "flexDirection", "column");
      _$setProp2(_el$41, "gap", 0);
      _$insertNode(_el$42, _el$43);
      _$insertNode(_el$42, _el$44);
      _$setProp2(_el$42, "flexDirection", "row");
      _$setProp2(_el$42, "gap", 2);
      _$insert2(_el$42, () => label(props.theme, "trail"), _el$43);
      _$setProp2(_el$43, "flexDirection", "row");
      _$setProp2(_el$43, "flexShrink", 0);
      _$insert2(_el$43, _$createComponent(For, {
        get each() {
          return trail().shown;
        },
        children: (entry) => {
          const copyable = interactive() && copyHint(entry);
          return (() => {
            var _el$48 = _$createElement2("box"), _el$49 = _$createElement2("text");
            _$insertNode(_el$48, _el$49);
            _$setProp2(_el$48, "flexDirection", "row");
            _$setProp2(_el$48, "onMouseUp", copyable ? (event) => {
              if (event.button !== 0)
                return;
              event.stopPropagation();
              copyAt(entry);
            } : undefined);
            _$setProp2(_el$49, "wrapMode", "none");
            _$insert2(_el$49, () => verdictEntryGlyph(entry, ascii()));
            _$effect2((_$p) => _$setProp2(_el$49, "fg", verdictEntryAccentColor(props.theme, entry, mono()), _$p));
            return _el$48;
          })();
        }
      }));
      _$insertNode(_el$44, _el$45);
      _$insertNode(_el$44, _el$46);
      _$insertNode(_el$44, _el$47);
      _$setProp2(_el$44, "wrapMode", "none");
      _$setProp2(_el$44, "flexShrink", 0);
      _$insert2(_el$44, () => trail().shown.length, _el$46);
      _$insert2(_el$44, total, _el$47);
      _$insert2(_el$44, () => total() === 1 ? "" : "s", null);
      _$insert2(_el$44, (() => {
        var _c$5 = _$memo2(() => dropped() > 0);
        return () => _c$5() ? ` \xB7 ${dropped()} older dropped (retention cap)` : "";
      })(), null);
      _$insert2(_el$44, () => {
        const t = copiedTurn();
        return t === null ? "" : ascii() ? ` \xB7 turn ${t} \xB7 + copied` : ` \xB7 turn ${t} \xB7 \u2713 copied`;
      }, null);
      _$insert2(_el$41, _$createComponent(WhyLedger, {
        get theme() {
          return props.theme;
        },
        get history() {
          return props.history;
        },
        get mono() {
          return props.mono;
        },
        get ascii() {
          return props.ascii;
        },
        get onCopyReason() {
          return props.onCopyReason;
        },
        get nowMs() {
          return props.nowMs;
        }
      }), null);
      _$effect2((_$p) => _$setProp2(_el$44, "fg", props.theme.text.muted, _$p));
      return _el$41;
    }
  });
};
var HistoryBlock = (props) => {
  const theme = () => props.theme;
  const mono = () => props.mono === true;
  const nowMs = () => props.nowMs?.() ?? Date.now();
  const ascii = () => motionDisabled(process.env) || mono();
  const history = () => props.goal.history ?? [];
  const counts = () => verdictCounts(history());
  const last = () => lastVerdict(history());
  const streak = () => verdictStreak(history());
  const streakSuffix = () => {
    const s = streak();
    const lowerBound = (props.goal.historyDropped ?? 0) > 0 && s.count >= history().length;
    return s.count >= 2 && s.verdict ? ` \xB7 ${lowerBound ? "at least " : ""}${s.count}x ${s.verdict.replace("_", " ")} in a row` : "";
  };
  const elapsed = () => formatDurationCoarse(props.elapsedMs());
  const countsText = () => {
    const c = counts();
    const parts = [`${c.met} met`, `${c.not_met} not_met`];
    if (c.impossible > 0)
      parts.push(`${c.impossible} impossible`);
    if ((props.goal.historyDropped ?? 0) > 0)
      parts.push("retained turns only");
    return parts.join(" \xB7 ");
  };
  return (() => {
    var _el$50 = _$createElement2("box"), _el$51 = _$createElement2("box");
    _$insertNode(_el$50, _el$51);
    _$setProp2(_el$50, "flexDirection", "column");
    _$setProp2(_el$50, "gap", 0);
    _$setProp2(_el$51, "flexDirection", "row");
    _$setProp2(_el$51, "gap", 2);
    _$insert2(_el$51, () => label(theme(), "history"), null);
    _$insert2(_el$51, _$createComponent(Show, {
      get when() {
        return last();
      },
      get fallback() {
        return (() => {
          var _el$52 = _$createElement2("text"), _el$53 = _$createTextNode(`no verdicts yet \xB7 `), _el$54 = _$createTextNode(` elapsed`);
          _$insertNode(_el$52, _el$53);
          _$insertNode(_el$52, _el$54);
          _$setProp2(_el$52, "wrapMode", "none");
          _$insert2(_el$52, elapsed, _el$54);
          _$effect2((_$p) => _$setProp2(_el$52, "fg", theme().text.faint, _$p));
          return _el$52;
        })();
      },
      children: (entry) => (() => {
        var _el$55 = _$createElement2("box"), _el$56 = _$createElement2("text"), _el$57 = _$createElement2("text");
        _$insertNode(_el$55, _el$56);
        _$insertNode(_el$55, _el$57);
        _$setProp2(_el$55, "flexDirection", "row");
        _$setProp2(_el$55, "gap", 2);
        _$setProp2(_el$55, "flexGrow", 1);
        _$setProp2(_el$56, "wrapMode", "none");
        _$setProp2(_el$56, "flexShrink", 0);
        _$insert2(_el$56, () => verdictEntryGlyph(entry(), ascii()));
        _$setProp2(_el$57, "wrapMode", "word");
        _$setProp2(_el$57, "flexGrow", 1);
        _$insert2(_el$57, () => `last ${entry().verdict.replace("_", " ")} (turn ${entry().turn}) \xB7 ${props.goal.turns} turn${props.goal.turns === 1 ? "" : "s"} \xB7 ${countsText()} \xB7 ${elapsed()} elapsed${streakSuffix()}`);
        _$effect2((_p$) => {
          var _v$25 = verdictEntryAccentColor(theme(), entry(), mono()), _v$26 = TextAttributes2.BOLD, _v$27 = theme().text.base;
          _v$25 !== _p$.e && (_p$.e = _$setProp2(_el$56, "fg", _v$25, _p$.e));
          _v$26 !== _p$.t && (_p$.t = _$setProp2(_el$56, "attributes", _v$26, _p$.t));
          _v$27 !== _p$.a && (_p$.a = _$setProp2(_el$57, "fg", _v$27, _p$.a));
          return _p$;
        }, {
          e: undefined,
          t: undefined,
          a: undefined
        });
        return _el$55;
      })()
    }), null);
    _$insert2(_el$50, _$createComponent(VerdictTrail, {
      get theme() {
        return theme();
      },
      get history() {
        return history();
      },
      get mono() {
        return mono();
      },
      ascii,
      get onCopyReason() {
        return props.onCopyReason;
      },
      nowMs,
      get dropped() {
        return props.goal.historyDropped;
      }
    }), null);
    _$effect2((_$p) => _$setProp2(_el$50, "marginTop", props.marginTop, _$p));
    return _el$50;
  })();
};

// src/tui/dialog/status.tsx
var FOREIGN_ROWS_VISIBLE = 4;
var FAILURE_ACK = "! failed";
var SWEEP_FAILURE_ACK = ` ${FAILURE_ACK}`;
var rowAck = (key, copied, failed, success) => failed === key ? FAILURE_ACK : copied === key ? success : null;
var foreignLiveRows = (others, ownSessionID) => (others ?? []).filter((o) => (o.status === "active" || o.status === "paused") && o.sessionID !== ownSessionID);
var FixRow = (props) => (() => {
  var _el$ = _$createElement3("box"), _el$2 = _$createElement3("text"), _el$4 = _$createElement3("text");
  _$insertNode2(_el$, _el$2);
  _$insertNode2(_el$, _el$4);
  _$setProp3(_el$, "flexDirection", "row");
  _$setProp3(_el$, "gap", 2);
  _$insertNode2(_el$2, _$createTextNode2(`fix`));
  _$setProp3(_el$2, "flexShrink", 0);
  _$setProp3(_el$2, "width", LABEL);
  _$setProp3(_el$4, "wrapMode", "word");
  _$setProp3(_el$4, "flexGrow", 1);
  _$insert3(_el$4, () => props.fix.text);
  _$effect3((_p$) => {
    var _v$ = props.theme.text.faint, _v$2 = fixAccentColor(props.theme, props.fix.tone === "error" ? "error" : "warning", props.mono());
    _v$ !== _p$.e && (_p$.e = _$setProp3(_el$2, "fg", _v$, _p$.e));
    _v$2 !== _p$.t && (_p$.t = _$setProp3(_el$4, "fg", _v$2, _p$.t));
    return _p$;
  }, {
    e: undefined,
    t: undefined
  });
  return _el$;
})();
var StatusDialogBody = (props) => {
  const theme = () => props.theme;
  const ascii = motionDisabled(process.env) || props.mono === true;
  const mono = () => props.mono === true;
  const [localView, setLocalView] = createSignal2("overview");
  const view = () => props.view?.() ?? localView();
  const setView = (next) => {
    const host = props.onViewChange;
    if (host) {
      try {
        host(next);
      } catch {}
    } else {
      setLocalView(next);
    }
  };
  const viewTab = (name) => (() => {
    var _el$5 = _$createElement3("box"), _el$6 = _$createElement3("text");
    _$insertNode2(_el$5, _el$6);
    _$setProp3(_el$5, "flexDirection", "row");
    _$setProp3(_el$5, "onMouseUp", (event) => {
      if (event.button !== 0)
        return;
      event.stopPropagation();
      if (view() !== name)
        setView(name);
    });
    _$setProp3(_el$6, "wrapMode", "none");
    _$insert3(_el$6, name);
    _$effect3((_p$) => {
      var _v$3 = view() === name ? theme().text.base : theme().text.faint, _v$4 = view() === name ? TextAttributes3.BOLD : undefined;
      _v$3 !== _p$.e && (_p$.e = _$setProp3(_el$6, "fg", _v$3, _p$.e));
      _v$4 !== _p$.t && (_p$.t = _$setProp3(_el$6, "attributes", _v$4, _p$.t));
      return _p$;
    }, {
      e: undefined,
      t: undefined
    });
    return _el$5;
  })();
  const ledger = () => view() === "ledger";
  const dossier = () => view() === "dossier";
  const dossierText = createMemo2(() => {
    const goal = props.goal;
    return goal ? buildLoopDossier(goal, untrack(() => props.nowMs())) : undefined;
  });
  const dossierRows = createMemo2(() => dossierText() === undefined ? [] : dossierLines(dossierText()));
  const outline = createMemo2(() => dossierText() === undefined ? [] : dossierOutline(dossierText()));
  const [findOpen, setFindOpen] = createSignal2(false);
  const [findQuery, setFindQuery] = createSignal2("");
  const [findRef, setFindRef] = createSignal2(undefined);
  const findQueryNow = () => findOpen() ? findQuery() : "";
  createEffect(() => props.onFindOpenChange?.(findOpen()));
  onCleanup2(() => {
    if (findOpen())
      props.onFindOpenChange?.(false);
  });
  const findLineMatch = createMemo2(() => findMatches(dossierRows().map((line) => line.text), findQueryNow()));
  const findCount = createMemo2(() => countMatches(dossierRows().map((line) => line.text), findQueryNow()));
  createEffect(() => {
    if (findOpen())
      findRef()?.focus();
  });
  createEffect(() => {
    if (!dossier()) {
      setFindOpen(false);
      setFindQuery("");
    }
  });
  const loopPosition = (goal) => {
    if (!goal.loopEnabled || !isLive(goal.status))
      return "";
    const cap = typeof goal.loopMaxLoops === "number" && goal.loopMaxLoops > 0 ? `/${goal.loopMaxLoops}` : "";
    return ` \xB7 v${goal.loopIteration ?? 1}${cap}`;
  };
  const label = (text) => (() => {
    var _el$7 = _$createElement3("text");
    _$setProp3(_el$7, "flexShrink", 0);
    _$setProp3(_el$7, "width", LABEL);
    _$insert3(_el$7, text);
    _$effect3((_$p) => _$setProp3(_el$7, "fg", theme().text.faint, _$p));
    return _el$7;
  })();
  const field = (name, children, wide = false) => (() => {
    var _el$8 = _$createElement3("box"), _el$9 = _$createElement3("text");
    _$insertNode2(_el$8, _el$9);
    _$setProp3(_el$8, "flexDirection", "row");
    _$setProp3(_el$8, "gap", 2);
    _$setProp3(_el$8, "alignItems", wide ? "flex-start" : undefined);
    _$insert3(_el$8, () => label(name), _el$9);
    _$setProp3(_el$9, "wrapMode", "word");
    _$setProp3(_el$9, "flexGrow", wide ? 1 : 0);
    _$insert3(_el$9, children);
    _$effect3((_$p) => _$setProp3(_el$9, "fg", theme().text.base, _$p));
    return _el$8;
  })();
  const stateColor = () => props.goal?.status ? stateAccentColor(theme(), props.goal.status, isRetryStuck(props.goal), mono()) : theme().text.muted;
  const g = () => props.goal;
  const OTHERS_VISIBLE = FOREIGN_ROWS_VISIBLE;
  const OTHERS_CONDITION_MAX = 34;
  const OTHERS_TAG_MAX = 12;
  const OTHERS_STATE_MAX = 7;
  const sessionTag = (sessionID) => {
    const label = props.sessionLabel?.(sessionID) ?? sessionID;
    return truncate(label, OTHERS_TAG_MAX);
  };
  const otherStateLabel = (other) => {
    const raw = other.loopEnabled ? `v${other.loopIteration ?? 1}${typeof other.loopMaxLoops === "number" && other.loopMaxLoops > 0 ? `/${other.loopMaxLoops}` : ""}` : other.status;
    return truncate(raw, OTHERS_STATE_MAX);
  };
  const othersLive = () => {
    const rows = foreignLiveRows(props.others, g()?.sessionID);
    return rows.length > 0 ? rows : undefined;
  };
  const remediation = () => {
    const goal = g();
    return goal ? remediationFor(goal) : undefined;
  };
  const hint = () => {
    const goal = g();
    return goal ? evaluatorHint(goal) : null;
  };
  const [copied, setCopied] = createSignal2(null);
  let copiedTimer;
  const [failed, setFailed] = createSignal2(null);
  let failedTimer;
  const acknowledge = (key) => {
    if (failed() === key) {
      setFailed(null);
      if (failedTimer)
        clearTimeout(failedTimer);
    }
    setCopied(key);
    if (copiedTimer)
      clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => setCopied(null), COPY_ACK_MS);
  };
  const failAck = (key) => {
    if (copied() === key) {
      setCopied(null);
      if (copiedTimer)
        clearTimeout(copiedTimer);
    }
    setFailed(key);
    if (failedTimer)
      clearTimeout(failedTimer);
    failedTimer = setTimeout(() => setFailed(null), COPY_ACK_MS);
  };
  onCleanup2(() => {
    if (copiedTimer)
      clearTimeout(copiedTimer);
    if (failedTimer)
      clearTimeout(failedTimer);
  });
  const [verifyAck, setVerifyAck] = createSignal2(null);
  let verifyTimer;
  onCleanup2(() => {
    if (verifyTimer)
      clearTimeout(verifyTimer);
  });
  const verifySuffix = () => verifyAck() ?? "";
  const [reachAck, setReachAck] = createSignal2(null);
  let reachTimer;
  onCleanup2(() => {
    if (reachTimer)
      clearTimeout(reachTimer);
  });
  const reachSuffix = () => reachAck() ?? "";
  const [signAck, setSignAck] = createSignal2(null);
  let signTimer;
  onCleanup2(() => {
    if (signTimer)
      clearTimeout(signTimer);
  });
  const signSuffix = () => signAck() ?? "";
  const [sealAck, setSealAck] = createSignal2(null);
  let sealTimer;
  onCleanup2(() => {
    if (sealTimer)
      clearTimeout(sealTimer);
  });
  const sealSuffix = () => sealAck() ?? "";
  const [reasonHovered, setReasonHovered] = createSignal2(false);
  const [conditionHovered, setConditionHovered] = createSignal2(false);
  const [verifyHovered, setVerifyHovered] = createSignal2(false);
  const [dossierHovered, setDossierHovered] = createSignal2(false);
  const [saveHovered, setSaveHovered] = createSignal2(false);
  const [verifyDossierHovered, setVerifyDossierHovered] = createSignal2(false);
  const [reachDossierHovered, setReachDossierHovered] = createSignal2(false);
  const [signDossierHovered, setSignDossierHovered] = createSignal2(false);
  const [sealDossierHovered, setSealDossierHovered] = createSignal2(false);
  const [othersHovered, setOthersHovered] = createSignal2(null);
  const [localOthersExpanded, setLocalOthersExpanded] = createSignal2(false);
  const compactMarkerNow = () => compactMarker(g()?.loopCompact, ascii);
  const [foldHovered, setFoldHovered] = createSignal2(false);
  const [findHovered, setFindHovered] = createSignal2(false);
  const [closeHovered, setCloseHovered] = createSignal2(false);
  const othersExpanded = () => props.expandedOthers?.() ?? localOthersExpanded();
  const toggleOthersExpanded = () => {
    try {
      if (props.onToggleExpandedOthers)
        return props.onToggleExpandedOthers();
      setLocalOthersExpanded((v) => !v);
    } catch {}
  };
  const copyCondition = (condition) => {
    if (!props.onCopyCondition)
      return;
    try {
      props.onCopyCondition(condition);
      acknowledge("condition");
    } catch {
      failAck("condition");
    }
  };
  const copyReason = (reason) => {
    if (!props.onCopyReason)
      return;
    try {
      props.onCopyReason(reason);
      acknowledge("reason");
    } catch {
      failAck("reason");
    }
  };
  const copyVerify = (tail, command) => {
    if (!props.onCopyVerify)
      return;
    try {
      props.onCopyVerify(tail || command);
      acknowledge("verify");
    } catch {
      failAck("verify");
    }
  };
  const copyDossier = () => {
    const text = dossierText();
    if (!props.onCopyDossier || text === undefined)
      return;
    try {
      props.onCopyDossier(text);
      acknowledge("dossier");
    } catch {
      failAck("dossier");
    }
  };
  const saveDossier = () => {
    if (!props.onSaveDossier)
      return;
    try {
      props.onSaveDossier();
      acknowledge("save");
    } catch {
      failAck("save");
    }
  };
  const verifyDossier = () => {
    if (!props.onVerifyDossier)
      return;
    try {
      const outcome = props.onVerifyDossier();
      if (outcome) {
        setVerifyAck(verifyAckSegment(outcome, ascii));
        if (verifyTimer)
          clearTimeout(verifyTimer);
        verifyTimer = setTimeout(() => setVerifyAck(null), SWEEP_ACK_MS);
      }
    } catch {
      setVerifyAck(SWEEP_FAILURE_ACK);
      if (verifyTimer)
        clearTimeout(verifyTimer);
      verifyTimer = setTimeout(() => setVerifyAck(null), SWEEP_ACK_MS);
    }
  };
  const reachDossier = () => {
    if (!props.onReachDossier)
      return;
    try {
      const outcome = props.onReachDossier();
      if (outcome) {
        setReachAck(reachAckSegment(outcome, ascii));
        if (reachTimer)
          clearTimeout(reachTimer);
        reachTimer = setTimeout(() => setReachAck(null), SWEEP_ACK_MS);
      }
    } catch {
      setReachAck(SWEEP_FAILURE_ACK);
      if (reachTimer)
        clearTimeout(reachTimer);
      reachTimer = setTimeout(() => setReachAck(null), SWEEP_ACK_MS);
    }
  };
  const signDossier = () => {
    if (!props.onSignDossier)
      return;
    try {
      const outcome = props.onSignDossier();
      if (outcome) {
        setSignAck(signAckSegment(outcome, ascii));
        if (signTimer)
          clearTimeout(signTimer);
        signTimer = setTimeout(() => setSignAck(null), SWEEP_ACK_MS);
      }
    } catch {
      setSignAck(SWEEP_FAILURE_ACK);
      if (signTimer)
        clearTimeout(signTimer);
      signTimer = setTimeout(() => setSignAck(null), SWEEP_ACK_MS);
    }
  };
  const sealDossier = () => {
    if (!props.onSealDossier)
      return;
    try {
      const outcome = props.onSealDossier();
      if (outcome) {
        setSealAck(sealAckSegment(outcome, ascii));
        if (sealTimer)
          clearTimeout(sealTimer);
        sealTimer = setTimeout(() => setSealAck(null), SWEEP_ACK_MS);
      }
    } catch {
      setSealAck(SWEEP_FAILURE_ACK);
      if (sealTimer)
        clearTimeout(sealTimer);
      sealTimer = setTimeout(() => setSealAck(null), SWEEP_ACK_MS);
    }
  };
  const copySection = (entry) => {
    if (!props.onCopyDossierSection)
      return;
    try {
      props.onCopyDossierSection(entry.label, entry.raw);
      acknowledge(`section:${entry.id}`);
    } catch {
      failAck(`section:${entry.id}`);
    }
  };
  const toggleFind = () => {
    if (findOpen()) {
      setFindQuery("");
      setFindOpen(false);
      return;
    }
    setFindOpen(true);
  };
  const closeFind = () => {
    setFindQuery("");
    setFindOpen(false);
  };
  const dossierRow = (line, index) => {
    const active = () => findQueryNow().trim().length > 0;
    const matchLine = () => active() && (findLineMatch()[index] ?? false);
    const dimmed = () => active() && !matchLine();
    const run = (fg, bold, wrap, grow) => {
      const normal = bold ? TextAttributes3.BOLD : undefined;
      return (() => {
        var _el$0 = _$createElement3("text");
        _$setProp3(_el$0, "wrapMode", wrap);
        _$setProp3(_el$0, "flexShrink", 0);
        _$setProp3(_el$0, "flexGrow", grow ? 1 : 0);
        _$insert3(_el$0, (() => {
          var _c$ = _$memo3(() => !!(active() && matchLine()));
          return () => _c$() ? segmentLine(line.text, findQueryNow()).map((segment) => segment.match ? (() => {
            var _el$1 = _$createElement3("strong");
            _$insert3(_el$1, () => segment.text);
            return _el$1;
          })() : segment.text) : line.text;
        })());
        _$effect3((_p$) => {
          var _v$5 = active() && dimmed() ? theme().text.faint : fg, _v$6 = active() && dimmed() ? undefined : normal;
          _v$5 !== _p$.e && (_p$.e = _$setProp3(_el$0, "fg", _v$5, _p$.e));
          _v$6 !== _p$.t && (_p$.t = _$setProp3(_el$0, "attributes", _v$6, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$0;
      })();
    };
    switch (line.kind) {
      case "title":
        return run(theme().text.base, true, "word");
      case "section":
        return run(theme().text.base, true, "word");
      case "quote":
        return run(theme().text.faint, false, "word");
      case "fence":
        return run(theme().text.faint, false, "word");
      case "table":
        return run(theme().text.muted, false, "word");
      case "bullet":
        return (() => {
          var _el$10 = _$createElement3("box"), _el$11 = _$createElement3("text");
          _$insertNode2(_el$10, _el$11);
          _$setProp3(_el$10, "flexDirection", "row");
          _$setProp3(_el$10, "gap", 1);
          _$setProp3(_el$10, "flexShrink", 0);
          _$insertNode2(_el$11, _$createTextNode2(`\xB7`));
          _$setProp3(_el$11, "wrapMode", "none");
          _$setProp3(_el$11, "flexShrink", 0);
          _$insert3(_el$10, () => run(theme().text.base, false, "word", true), null);
          _$effect3((_$p) => _$setProp3(_el$11, "fg", theme().text.faint, _$p));
          return _el$10;
        })();
      case "blank":
        return (() => {
          var _el$13 = _$createElement3("text");
          _$insertNode2(_el$13, _$createTextNode2(` `));
          _$setProp3(_el$13, "wrapMode", "none");
          _$setProp3(_el$13, "flexShrink", 0);
          return _el$13;
        })();
      case "body":
      default:
        return run(theme().text.base, false, "word");
    }
  };
  const stripRow = (goalSnap) => (() => {
    var _el$15 = _$createElement3("box"), _el$16 = _$createElement3("text"), _el$18 = _$createElement3("text"), _el$20 = _$createElement3("box"), _el$21 = _$createElement3("text"), _el$22 = _$createElement3("text"), _el$23 = _$createTextNode2(` \xB7 `), _el$24 = _$createTextNode2(` turn`);
    _$insertNode2(_el$15, _el$16);
    _$insertNode2(_el$15, _el$18);
    _$insertNode2(_el$15, _el$20);
    _$insertNode2(_el$15, _el$21);
    _$insertNode2(_el$15, _el$22);
    _$setProp3(_el$15, "flexDirection", "row");
    _$setProp3(_el$15, "gap", 2);
    _$insert3(_el$15, () => viewTab("overview"), _el$16);
    _$insertNode2(_el$16, _$createTextNode2(`\xB7`));
    _$setProp3(_el$16, "wrapMode", "none");
    _$insert3(_el$15, () => viewTab("ledger"), _el$18);
    _$insertNode2(_el$18, _$createTextNode2(`\xB7`));
    _$setProp3(_el$18, "wrapMode", "none");
    _$insert3(_el$15, () => viewTab("dossier"), _el$20);
    _$setProp3(_el$20, "flexGrow", 1);
    _$insert3(_el$21, (() => {
      var _c$2 = _$memo3(() => !!(goalSnap.status === "active" && isRetryStuck(goalSnap)));
      return () => _c$2() ? "stuck" : goalSnap.status;
    })());
    _$insertNode2(_el$22, _el$23);
    _$insertNode2(_el$22, _el$24);
    _$insert3(_el$22, () => formatDurationCoarse(props.elapsedMs()), _el$23);
    _$insert3(_el$22, () => goalSnap.turns, _el$24);
    _$insert3(_el$22, () => goalSnap.turns === 1 ? "" : "s", null);
    _$insert3(_el$22, () => loopPosition(goalSnap), null);
    _$insert3(_el$22, (() => {
      var _c$3 = _$memo3(() => !!(goalSnap.evaluating || goalSnap.waiting || goalSnap.queued || isRetryStuck(goalSnap)));
      return () => _c$3() ? ` \xB7 ${activityWord(goalSnap)}` : "";
    })(), null);
    _$effect3((_p$) => {
      var _v$7 = theme().text.faint, _v$8 = theme().text.faint, _v$9 = stateColor(), _v$0 = TextAttributes3.BOLD, _v$1 = theme().text.muted;
      _v$7 !== _p$.e && (_p$.e = _$setProp3(_el$16, "fg", _v$7, _p$.e));
      _v$8 !== _p$.t && (_p$.t = _$setProp3(_el$18, "fg", _v$8, _p$.t));
      _v$9 !== _p$.a && (_p$.a = _$setProp3(_el$21, "fg", _v$9, _p$.a));
      _v$0 !== _p$.o && (_p$.o = _$setProp3(_el$21, "attributes", _v$0, _p$.o));
      _v$1 !== _p$.i && (_p$.i = _$setProp3(_el$22, "fg", _v$1, _p$.i));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined,
      o: undefined,
      i: undefined
    });
    return _el$15;
  })();
  const renderHistory = (goal) => _$createComponent2(Show2, {
    get when() {
      return !dossier();
    },
    get children() {
      return [_$createComponent2(Show2, {
        get when() {
          return goal().loopEnabled;
        },
        get children() {
          return _$createComponent2(LoopSection, {
            get goal() {
              return goal();
            },
            get theme() {
              return theme();
            },
            get elapsedMs() {
              return props.elapsedMs;
            },
            get nowMs() {
              return props.nowMs;
            },
            get mono() {
              return mono();
            },
            get onCopySummary() {
              return props.onCopySummary;
            },
            get onCopyReason() {
              return props.onCopyReason;
            },
            get onCopyAttestation() {
              return props.onCopyAttestation;
            },
            get onCopyTally() {
              return props.onCopyTally;
            },
            get expanded() {
              return props.expanded;
            },
            get onToggleExpanded() {
              return props.onToggleExpanded;
            },
            marginTop: -1
          });
        }
      }), _$createComponent2(Show2, {
        get when() {
          return !goal().loopEnabled;
        },
        get children() {
          return _$createComponent2(HistoryBlock, {
            get goal() {
              return goal();
            },
            get theme() {
              return theme();
            },
            get elapsedMs() {
              return props.elapsedMs;
            },
            get nowMs() {
              return props.nowMs;
            },
            get mono() {
              return mono();
            },
            get onCopyReason() {
              return props.onCopyReason;
            },
            marginTop: -1
          });
        }
      })];
    }
  });
  const trailRows = () => (props.trail?.() ?? []).slice(-3).reverse();
  const renderOverview = (goal) => _$createComponent2(Show2, {
    get when() {
      return view() === "overview";
    },
    get children() {
      var _el$25 = _$createElement3("box"), _el$28 = _$createElement3("box"), _el$29 = _$createElement3("text");
      _$insertNode2(_el$25, _el$28);
      _$setProp3(_el$25, "flexDirection", "column");
      _$setProp3(_el$25, "gap", 0);
      _$insert3(_el$25, () => stripRow(goal()), _el$28);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return workflowRows(goal(), ascii).length > 0;
        },
        get children() {
          var _el$26 = _$createElement3("box");
          _$setProp3(_el$26, "flexDirection", "column");
          _$setProp3(_el$26, "gap", 0);
          _$insert3(_el$26, _$createComponent2(For2, {
            get each() {
              return workflowRows(goal(), ascii);
            },
            children: (row) => (() => {
              var _el$30 = _$createElement3("box"), _el$31 = _$createElement3("text");
              _$insertNode2(_el$30, _el$31);
              _$setProp3(_el$30, "flexDirection", "row");
              _$setProp3(_el$30, "gap", 2);
              _$insert3(_el$30, () => label(row.label), _el$31);
              _$setProp3(_el$31, "wrapMode", "word");
              _$setProp3(_el$31, "flexGrow", 1);
              _$insert3(_el$31, () => row.text);
              _$effect3((_$p) => _$setProp3(_el$31, "fg", row.tone === "warning" ? mono() ? theme().text.base : theme().text.feedback.warning.base : row.tone === "success" ? mono() ? theme().text.base : theme().text.feedback.info.base : theme().text.muted, _$p));
              return _el$30;
            })()
          }));
          return _el$26;
        }
      }), _el$28);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return trailRows().length > 0;
        },
        get children() {
          var _el$27 = _$createElement3("box");
          _$setProp3(_el$27, "flexDirection", "column");
          _$setProp3(_el$27, "gap", 0);
          _$insert3(_el$27, () => label("signals"), null);
          _$insert3(_el$27, _$createComponent2(For2, {
            get each() {
              return trailRows();
            },
            children: (notice) => (() => {
              var _el$32 = _$createElement3("box"), _el$33 = _$createElement3("text"), _el$34 = _$createElement3("text");
              _$insertNode2(_el$32, _el$33);
              _$insertNode2(_el$32, _el$34);
              _$setProp3(_el$32, "flexDirection", "row");
              _$setProp3(_el$32, "gap", 2);
              _$setProp3(_el$33, "wrapMode", "none");
              _$setProp3(_el$33, "flexShrink", 0);
              _$setProp3(_el$33, "width", LABEL);
              _$insert3(_el$33, () => notice.kind);
              _$setProp3(_el$34, "wrapMode", "word");
              _$setProp3(_el$34, "flexGrow", 1);
              _$insert3(_el$34, () => truncate(notice.message.replace(/\s+/g, " "), 96));
              _$effect3((_p$) => {
                var _v$10 = theme().text.faint, _v$11 = notice.level === "error" || notice.level === "warning" ? mono() ? theme().text.base : theme().text.feedback.warning.base : theme().text.muted;
                _v$10 !== _p$.e && (_p$.e = _$setProp3(_el$33, "fg", _v$10, _p$.e));
                _v$11 !== _p$.t && (_p$.t = _$setProp3(_el$34, "fg", _v$11, _p$.t));
                return _p$;
              }, {
                e: undefined,
                t: undefined
              });
              return _el$32;
            })()
          }), null);
          return _el$27;
        }
      }), _el$28);
      _$insertNode2(_el$28, _el$29);
      _$setProp3(_el$28, "flexDirection", "row");
      _$setProp3(_el$28, "gap", 2);
      _$setProp3(_el$28, "alignItems", "flex-start");
      _$setProp3(_el$28, "onMouseUp", (event) => {
        if (event.button !== 0)
          return;
        event.stopPropagation();
        copyCondition(goal().condition);
      });
      _$setProp3(_el$28, "onMouseOver", () => setConditionHovered(true));
      _$setProp3(_el$28, "onMouseOut", () => setConditionHovered(false));
      _$insert3(_el$28, () => label("goal"), _el$29);
      _$setProp3(_el$29, "wrapMode", "word");
      _$setProp3(_el$29, "flexGrow", 1);
      _$insert3(_el$29, () => goal().condition);
      _$insert3(_el$28, _$createComponent2(Affordance, {
        get theme() {
          return theme();
        },
        mono,
        verb: "copy",
        get hovered() {
          return conditionHovered();
        },
        get ack() {
          return rowAck("condition", copied(), failed(), ascii ? "+ copied" : "\u2713 copied");
        }
      }), null);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return goal().reason;
        },
        children: (reason) => _$createComponent2(Show2, {
          get when() {
            return props.onCopyReason;
          },
          get fallback() {
            return field(goal().status === "active" ? "evaluator" : "reason", reason(), true);
          },
          get children() {
            var _el$35 = _$createElement3("box"), _el$36 = _$createElement3("text");
            _$insertNode2(_el$35, _el$36);
            _$setProp3(_el$35, "flexDirection", "row");
            _$setProp3(_el$35, "gap", 2);
            _$setProp3(_el$35, "alignItems", "flex-start");
            _$setProp3(_el$35, "onMouseUp", (event) => {
              if (event.button !== 0)
                return;
              event.stopPropagation();
              copyReason(reason());
            });
            _$setProp3(_el$35, "onMouseOver", () => setReasonHovered(true));
            _$setProp3(_el$35, "onMouseOut", () => setReasonHovered(false));
            _$insert3(_el$35, () => label(goal().status === "active" ? "evaluator" : "reason"), _el$36);
            _$setProp3(_el$36, "wrapMode", "word");
            _$setProp3(_el$36, "flexGrow", 1);
            _$insert3(_el$36, reason);
            _$insert3(_el$35, _$createComponent2(Affordance, {
              get theme() {
                return theme();
              },
              mono,
              verb: "copy",
              get hovered() {
                return reasonHovered();
              },
              get ack() {
                return rowAck("reason", copied(), failed(), ascii ? "+ copied" : "\u2713 copied");
              }
            }), null);
            _$effect3((_$p) => _$setProp3(_el$36, "fg", theme().text.base, _$p));
            return _el$35;
          }
        })
      }), null);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return hint();
        },
        children: (h) => (() => {
          var _el$37 = _$createElement3("box"), _el$38 = _$createElement3("text");
          _$insertNode2(_el$37, _el$38);
          _$setProp3(_el$37, "flexDirection", "row");
          _$setProp3(_el$37, "gap", 2);
          _$insert3(_el$37, () => label("hint"), _el$38);
          _$setProp3(_el$38, "wrapMode", "word");
          _$setProp3(_el$38, "flexGrow", 1);
          _$insert3(_el$38, () => h().full);
          _$effect3((_$p) => _$setProp3(_el$38, "fg", theme().text.muted, _$p));
          return _el$37;
        })()
      }), null);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return remediation();
        },
        children: (fix) => _$createComponent2(FixRow, {
          get theme() {
            return theme();
          },
          mono,
          get fix() {
            return fix();
          }
        })
      }), null);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return goal().lastVerify;
        },
        children: (verify) => {
          const ok = () => verify().code === 0;
          const glyph = () => ok() ? ascii ? "+" : "\u2713" : ascii ? "x" : "\u2717";
          const outcome = () => ok() ? "exit 0" : verify().timedOut ? "timed out" : `exit ${verify().code ?? "unknown"}`;
          const glyphColor = () => mono() ? theme().text.base : ok() ? theme().text.feedback.info.base : theme().text.feedback.warning.base;
          const inner = () => (() => {
            var _el$39 = _$createElement3("box"), _el$40 = _$createElement3("box"), _el$41 = _$createElement3("text"), _el$43 = _$createElement3("text"), _el$44 = _$createElement3("box"), _el$45 = _$createElement3("text"), _el$46 = _$createElement3("text");
            _$insertNode2(_el$39, _el$40);
            _$insertNode2(_el$39, _el$44);
            _$setProp3(_el$39, "flexDirection", "column");
            _$setProp3(_el$39, "flexGrow", 1);
            _$insertNode2(_el$40, _el$41);
            _$insertNode2(_el$40, _el$43);
            _$setProp3(_el$40, "flexDirection", "row");
            _$setProp3(_el$40, "gap", 1);
            _$insertNode2(_el$41, _$createTextNode2(`$`));
            _$setProp3(_el$41, "wrapMode", "none");
            _$setProp3(_el$43, "wrapMode", "word");
            _$setProp3(_el$43, "flexGrow", 1);
            _$insert3(_el$43, () => verify().command);
            _$insertNode2(_el$44, _el$45);
            _$insertNode2(_el$44, _el$46);
            _$setProp3(_el$44, "flexDirection", "row");
            _$setProp3(_el$44, "gap", 1);
            _$setProp3(_el$45, "wrapMode", "none");
            _$insert3(_el$45, glyph);
            _$setProp3(_el$46, "wrapMode", "none");
            _$setProp3(_el$46, "flexShrink", 0);
            _$insert3(_el$46, () => `${outcome()} \xB7 ${relativeTime(verify().at, props.nowMs())}`);
            _$insert3(_el$39, _$createComponent2(Show2, {
              get when() {
                return verify().tail;
              },
              children: (t) => (() => {
                var _el$47 = _$createElement3("text");
                _$setProp3(_el$47, "wrapMode", "word");
                _$insert3(_el$47, t);
                _$effect3((_$p) => _$setProp3(_el$47, "fg", theme().text.faint, _$p));
                return _el$47;
              })()
            }), null);
            _$effect3((_p$) => {
              var _v$12 = mono() ? theme().text.base : theme().text.faint, _v$13 = theme().text.base, _v$14 = glyphColor(), _v$15 = theme().text.muted;
              _v$12 !== _p$.e && (_p$.e = _$setProp3(_el$41, "fg", _v$12, _p$.e));
              _v$13 !== _p$.t && (_p$.t = _$setProp3(_el$43, "fg", _v$13, _p$.t));
              _v$14 !== _p$.a && (_p$.a = _$setProp3(_el$45, "fg", _v$14, _p$.a));
              _v$15 !== _p$.o && (_p$.o = _$setProp3(_el$46, "fg", _v$15, _p$.o));
              return _p$;
            }, {
              e: undefined,
              t: undefined,
              a: undefined,
              o: undefined
            });
            return _el$39;
          })();
          return _$createComponent2(Show2, {
            get when() {
              return props.onCopyVerify;
            },
            get fallback() {
              return (() => {
                var _el$49 = _$createElement3("box");
                _$setProp3(_el$49, "flexDirection", "row");
                _$setProp3(_el$49, "gap", 2);
                _$insert3(_el$49, () => label("verify"), null);
                _$insert3(_el$49, inner, null);
                return _el$49;
              })();
            },
            get children() {
              var _el$48 = _$createElement3("box");
              _$setProp3(_el$48, "flexDirection", "row");
              _$setProp3(_el$48, "gap", 2);
              _$setProp3(_el$48, "onMouseUp", (event) => {
                if (event.button !== 0)
                  return;
                event.stopPropagation();
                copyVerify(verify().tail ?? "", verify().command);
              });
              _$setProp3(_el$48, "onMouseOver", () => setVerifyHovered(true));
              _$setProp3(_el$48, "onMouseOut", () => setVerifyHovered(false));
              _$insert3(_el$48, () => label("verify"), null);
              _$insert3(_el$48, inner, null);
              _$insert3(_el$48, _$createComponent2(Affordance, {
                get theme() {
                  return theme();
                },
                mono,
                verb: "copy",
                get hovered() {
                  return verifyHovered();
                },
                get ack() {
                  return rowAck("verify", copied(), failed(), ascii ? "+ copied" : "\u2713 copied");
                }
              }), null);
              return _el$48;
            }
          });
        }
      }), null);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return goal().spend;
        },
        children: (spend) => field("spend", formatSpend(spend()))
      }), null);
      _$insert3(_el$25, _$createComponent2(Show2, {
        get when() {
          return goal().contextSize !== undefined;
        },
        get children() {
          return (() => {
            const capacity = () => goal().contextLimit ?? goal().compactAtTokens;
            const meter = () => contextMeter(goal().contextSize, capacity(), CONTEXT_BAR_CELLS, ascii);
            const hot = () => meter().hot;
            const fg = () => mono() ? theme().text.base : hot() ? theme().text.feedback.warning.base : theme().text.feedback.info.base;
            return (() => {
              var _el$50 = _$createElement3("box");
              _$setProp3(_el$50, "flexDirection", "row");
              _$setProp3(_el$50, "gap", 2);
              _$insert3(_el$50, () => label("context"), null);
              _$insert3(_el$50, _$createComponent2(Show2, {
                get when() {
                  return capacity() !== undefined;
                },
                get fallback() {
                  return (() => {
                    var _el$53 = _$createElement3("box"), _el$54 = _$createElement3("text");
                    _$insertNode2(_el$53, _el$54);
                    _$setProp3(_el$53, "flexDirection", "row");
                    _$setProp3(_el$53, "gap", 1);
                    _$setProp3(_el$54, "wrapMode", "none");
                    _$insert3(_el$54, () => `~${formatTokens(goal().contextSize)} tokens`);
                    _$insert3(_el$53, _$createComponent2(Show2, {
                      get when() {
                        return compactMarkerNow();
                      },
                      children: (m) => (() => {
                        var _el$55 = _$createElement3("text");
                        _$setProp3(_el$55, "wrapMode", "none");
                        _$setProp3(_el$55, "flexShrink", 0);
                        _$insert3(_el$55, () => `\xB7 ${m().text}`);
                        _$effect3((_$p) => _$setProp3(_el$55, "fg", compactMarkerFg(theme(), m().tone, mono()), _$p));
                        return _el$55;
                      })()
                    }), null);
                    _$effect3((_$p) => _$setProp3(_el$54, "fg", theme().text.muted, _$p));
                    return _el$53;
                  })();
                },
                get children() {
                  return [(() => {
                    var _el$51 = _$createElement3("text");
                    _$setProp3(_el$51, "wrapMode", "none");
                    _$insert3(_el$51, () => meter().text);
                    _$effect3((_$p) => _$setProp3(_el$51, "fg", fg(), _$p));
                    return _el$51;
                  })(), (() => {
                    var _el$52 = _$createElement3("text");
                    _$setProp3(_el$52, "wrapMode", "none");
                    _$insert3(_el$52, () => `~${formatTokens(goal().contextSize)} of ${formatTokens(capacity())} \xB7 ${meter().pct}%`);
                    _$effect3((_$p) => _$setProp3(_el$52, "fg", mono() ? theme().text.muted : hot() ? theme().text.feedback.warning.base : theme().text.muted, _$p));
                    return _el$52;
                  })(), _$createComponent2(Show2, {
                    get when() {
                      return compactMarkerNow();
                    },
                    children: (m) => (() => {
                      var _el$56 = _$createElement3("text");
                      _$setProp3(_el$56, "wrapMode", "none");
                      _$setProp3(_el$56, "flexShrink", 0);
                      _$insert3(_el$56, () => `\xB7 ${m().text}`);
                      _$effect3((_$p) => _$setProp3(_el$56, "fg", compactMarkerFg(theme(), m().tone, mono()), _$p));
                      return _el$56;
                    })()
                  })];
                }
              }), null);
              return _el$50;
            })();
          })();
        }
      }), null);
      _$effect3((_$p) => _$setProp3(_el$29, "fg", theme().text.base, _$p));
      return _el$25;
    }
  });
  const renderElsewhere = () => _$createComponent2(Show2, {
    get when() {
      return view() === "overview";
    },
    get children() {
      return [_$createComponent2(Show2, {
        get when() {
          return props.noticeOthersStale?.();
        },
        get children() {
          var _el$57 = _$createElement3("text");
          _$insertNode2(_el$57, _$createTextNode2(`elsewhere unavailable - last known other sessions shown`));
          _$setProp3(_el$57, "wrapMode", "word");
          _$effect3((_$p) => _$setProp3(_el$57, "fg", theme().text.faint, _$p));
          return _el$57;
        }
      }), _$createComponent2(Show2, {
        get when() {
          return othersLive();
        },
        children: (rows) => (() => {
          var _el$59 = _$createElement3("box"), _el$60 = _$createElement3("box"), _el$61 = _$createElement3("text");
          _$insertNode2(_el$59, _el$60);
          _$setProp3(_el$59, "flexDirection", "column");
          _$insertNode2(_el$60, _el$61);
          _$setProp3(_el$60, "flexDirection", "row");
          _$setProp3(_el$60, "gap", 2);
          _$insert3(_el$60, () => label("elsewhere"), _el$61);
          _$setProp3(_el$61, "wrapMode", "word");
          _$setProp3(_el$61, "flexGrow", 1);
          _$insert3(_el$61, () => `${rows().length} other session${rows().length === 1 ? "" : "s"} holding live goals${props.onViewTranscript ? " \xB7 click a row to open its transcript" : ""}`);
          _$insert3(_el$59, _$createComponent2(For2, {
            get each() {
              return _$memo3(() => !!othersExpanded())() ? rows() : rows().slice(0, OTHERS_VISIBLE);
            },
            children: (other, index) => {
              const jump = props.onViewTranscript;
              const hovered = () => othersHovered() === other.sessionID;
              const digit = () => index() < FOREIGN_ROWS_VISIBLE ? index() + 1 : undefined;
              return (() => {
                var _el$64 = _$createElement3("box"), _el$65 = _$createElement3("text"), _el$66 = _$createElement3("text"), _el$67 = _$createElement3("text"), _el$68 = _$createElement3("text");
                _$insertNode2(_el$64, _el$65);
                _$insertNode2(_el$64, _el$66);
                _$insertNode2(_el$64, _el$67);
                _$insertNode2(_el$64, _el$68);
                _$setProp3(_el$64, "flexDirection", "row");
                _$setProp3(_el$64, "gap", 2);
                _$setProp3(_el$64, "onMouseUp", jump ? (event) => {
                  if (event.button !== 0)
                    return;
                  event.stopPropagation();
                  try {
                    jump(other.sessionID);
                  } catch {}
                } : undefined);
                _$setProp3(_el$64, "onMouseOver", jump ? () => setOthersHovered(other.sessionID) : undefined);
                _$setProp3(_el$64, "onMouseOut", jump ? () => setOthersHovered(null) : undefined);
                _$insert3(_el$64, (() => {
                  var _c$5 = _$memo3(() => !!(jump && digit() !== undefined));
                  return () => _c$5() ? (() => {
                    var _el$69 = _$createElement3("text");
                    _$setProp3(_el$69, "wrapMode", "none");
                    _$setProp3(_el$69, "flexShrink", 0);
                    _$setProp3(_el$69, "width", LABEL);
                    _$insert3(_el$69, digit);
                    _$effect3((_$p) => _$setProp3(_el$69, "fg", theme().text.faint, _$p));
                    return _el$69;
                  })() : label("");
                })(), _el$65);
                _$setProp3(_el$65, "wrapMode", "none");
                _$setProp3(_el$65, "flexShrink", 0);
                _$insert3(_el$65, (() => {
                  var _c$6 = _$memo3(() => !!mono());
                  return () => _c$6() ? other.status === "active" ? "*" : "|" : other.status === "active" ? "\u25CF" : "\u2016";
                })());
                _$setProp3(_el$66, "wrapMode", "none");
                _$setProp3(_el$66, "flexShrink", 0);
                _$setProp3(_el$66, "width", 12);
                _$insert3(_el$66, () => sessionTag(other.sessionID));
                _$setProp3(_el$67, "wrapMode", "none");
                _$setProp3(_el$67, "flexShrink", 0);
                _$setProp3(_el$67, "width", 7);
                _$insert3(_el$67, () => otherStateLabel(other));
                _$setProp3(_el$68, "wrapMode", "none");
                _$setProp3(_el$68, "flexGrow", 1);
                _$insert3(_el$68, () => truncate(other.condition.replace(/\s+/g, " ").trim(), OTHERS_CONDITION_MAX, ascii ? "..." : "\u2026"));
                _$insert3(_el$64, jump !== undefined ? _$createComponent2(Affordance, {
                  get theme() {
                    return theme();
                  },
                  mono,
                  verb: ascii ? "-> transcript" : "\u2192 transcript",
                  get hovered() {
                    return hovered();
                  },
                  width: 13
                }) : null, null);
                _$effect3((_p$) => {
                  var _v$16 = stateAccentColor(theme(), other.status, isRetryStuck(other), mono()), _v$17 = theme().text.muted, _v$18 = theme().text.faint, _v$19 = theme().text.muted;
                  _v$16 !== _p$.e && (_p$.e = _$setProp3(_el$65, "fg", _v$16, _p$.e));
                  _v$17 !== _p$.t && (_p$.t = _$setProp3(_el$66, "fg", _v$17, _p$.t));
                  _v$18 !== _p$.a && (_p$.a = _$setProp3(_el$67, "fg", _v$18, _p$.a));
                  _v$19 !== _p$.o && (_p$.o = _$setProp3(_el$68, "fg", _v$19, _p$.o));
                  return _p$;
                }, {
                  e: undefined,
                  t: undefined,
                  a: undefined,
                  o: undefined
                });
                return _el$64;
              })();
            }
          }), null);
          _$insert3(_el$59, _$createComponent2(Show2, {
            get when() {
              return rows().length > OTHERS_VISIBLE;
            },
            get children() {
              var _el$62 = _$createElement3("box"), _el$63 = _$createElement3("text");
              _$insertNode2(_el$62, _el$63);
              _$setProp3(_el$62, "flexDirection", "row");
              _$setProp3(_el$62, "gap", 2);
              _$setProp3(_el$62, "onMouseUp", (event) => {
                if (event.button !== 0)
                  return;
                event.stopPropagation();
                toggleOthersExpanded();
              });
              _$setProp3(_el$62, "onMouseOver", () => setFoldHovered(true));
              _$setProp3(_el$62, "onMouseOut", () => setFoldHovered(false));
              _$insert3(_el$62, () => label(""), _el$63);
              _$setProp3(_el$63, "wrapMode", "none");
              _$insert3(_el$63, (() => {
                var _c$4 = _$memo3(() => !!othersExpanded());
                return () => _c$4() ? `fold to ${FOREIGN_ROWS_VISIBLE}` : `+${rows().length - OTHERS_VISIBLE} more`;
              })());
              _$insert3(_el$62, _$createComponent2(Affordance, {
                get theme() {
                  return theme();
                },
                mono,
                get verb() {
                  return props.onToggleExpandedOthers ? "click \xB7 m" : "click";
                },
                get hovered() {
                  return foldHovered();
                },
                width: 9
              }), null);
              _$effect3((_$p) => _$setProp3(_el$63, "fg", theme().text.muted, _$p));
              return _el$62;
            }
          }), null);
          _$effect3((_$p) => _$setProp3(_el$61, "fg", theme().text.faint, _$p));
          return _el$59;
        })()
      })];
    }
  });
  const renderLedger = (goal) => _$createComponent2(Show2, {
    get when() {
      return ledger();
    },
    get children() {
      return [_$createComponent2(Show2, {
        get when() {
          return _$memo3(() => !!ledger())() && remediation();
        },
        children: (fix) => _$createComponent2(FixRow, {
          get theme() {
            return theme();
          },
          mono,
          get fix() {
            return fix();
          }
        })
      }), _$createComponent2(Show2, {
        get when() {
          return ledger();
        },
        get children() {
          return stripRow(goal());
        }
      })];
    }
  });
  const renderDossier = (goal) => _$createComponent2(Show2, {
    get when() {
      return dossier();
    },
    get children() {
      var _el$70 = _$createElement3("box"), _el$71 = _$createElement3("box"), _el$72 = _$createElement3("text"), _el$79 = _$createElement3("box"), _el$81 = _$createElement3("box");
      _$insertNode2(_el$70, _el$71);
      _$insertNode2(_el$70, _el$79);
      _$setProp3(_el$70, "flexDirection", "column");
      _$setProp3(_el$70, "gap", 1);
      _$insert3(_el$70, () => stripRow(goal()), _el$71);
      _$insert3(_el$70, (() => {
        var _c$7 = _$memo3(() => !!props.onCopyDossier);
        return () => _c$7() ? (() => {
          var _el$82 = _$createElement3("box"), _el$83 = _$createElement3("text");
          _$insertNode2(_el$82, _el$83);
          _$setProp3(_el$82, "flexDirection", "row");
          _$setProp3(_el$82, "gap", 2);
          _$setProp3(_el$82, "onMouseUp", (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            copyDossier();
          });
          _$setProp3(_el$82, "onMouseOver", () => setDossierHovered(true));
          _$setProp3(_el$82, "onMouseOut", () => setDossierHovered(false));
          _$insert3(_el$82, () => label("dossier"), _el$83);
          _$insertNode2(_el$83, _$createTextNode2(`the whole record as markdown`));
          _$setProp3(_el$83, "wrapMode", "word");
          _$setProp3(_el$83, "flexGrow", 1);
          _$insert3(_el$82, _$createComponent2(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "copy",
            get hovered() {
              return dossierHovered();
            },
            get ack() {
              return rowAck("dossier", copied(), failed(), ascii ? "+ copied" : "\u2713 copied");
            }
          }), null);
          _$effect3((_$p) => _$setProp3(_el$83, "fg", theme().text.base, _$p));
          return _el$82;
        })() : (() => {
          var _el$85 = _$createElement3("box"), _el$86 = _$createElement3("text");
          _$insertNode2(_el$85, _el$86);
          _$setProp3(_el$85, "flexDirection", "row");
          _$setProp3(_el$85, "gap", 2);
          _$insert3(_el$85, () => label("dossier"), _el$86);
          _$insertNode2(_el$86, _$createTextNode2(`the whole record as markdown`));
          _$setProp3(_el$86, "wrapMode", "word");
          _$setProp3(_el$86, "flexGrow", 1);
          _$effect3((_$p) => _$setProp3(_el$86, "fg", theme().text.muted, _$p));
          return _el$85;
        })();
      })(), _el$71);
      _$insert3(_el$70, (() => {
        var _c$8 = _$memo3(() => !!props.onSaveDossier);
        return () => _c$8() ? (() => {
          var _el$88 = _$createElement3("box"), _el$89 = _$createElement3("text");
          _$insertNode2(_el$88, _el$89);
          _$setProp3(_el$88, "flexDirection", "row");
          _$setProp3(_el$88, "gap", 2);
          _$setProp3(_el$88, "onMouseUp", (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            saveDossier();
          });
          _$setProp3(_el$88, "onMouseOver", () => setSaveHovered(true));
          _$setProp3(_el$88, "onMouseOut", () => setSaveHovered(false));
          _$insert3(_el$88, () => label("save"), _el$89);
          _$insertNode2(_el$89, _$createTextNode2(`the whole record as a file`));
          _$setProp3(_el$89, "wrapMode", "word");
          _$setProp3(_el$89, "flexGrow", 1);
          _$insert3(_el$88, _$createComponent2(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "save",
            get hovered() {
              return saveHovered();
            },
            get ack() {
              return rowAck("save", copied(), failed(), ascii ? "+ saved" : "\u2713 saved");
            }
          }), null);
          _$effect3((_$p) => _$setProp3(_el$89, "fg", theme().text.base, _$p));
          return _el$88;
        })() : null;
      })(), _el$71);
      _$insert3(_el$70, (() => {
        var _c$9 = _$memo3(() => !!props.onVerifyDossier);
        return () => _c$9() ? (() => {
          var _el$91 = _$createElement3("box"), _el$92 = _$createElement3("text");
          _$insertNode2(_el$91, _el$92);
          _$setProp3(_el$91, "flexDirection", "row");
          _$setProp3(_el$91, "gap", 2);
          _$setProp3(_el$91, "zIndex", 1);
          _$setProp3(_el$91, "onMouseUp", (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            verifyDossier();
          });
          _$setProp3(_el$91, "onMouseOver", () => setVerifyDossierHovered(true));
          _$setProp3(_el$91, "onMouseOut", () => setVerifyDossierHovered(false));
          _$insert3(_el$91, () => label("verify"), _el$92);
          _$setProp3(_el$92, "wrapMode", "word");
          _$setProp3(_el$92, "flexGrow", 1);
          _$insert3(_el$92, () => `the shas the record quotes, checked${verifySuffix()}`);
          _$insert3(_el$91, _$createComponent2(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "verify",
            get hovered() {
              return verifyDossierHovered();
            },
            width: 6
          }), null);
          _$effect3((_$p) => _$setProp3(_el$92, "fg", theme().text.base, _$p));
          return _el$91;
        })() : null;
      })(), _el$71);
      _$insert3(_el$70, (() => {
        var _c$0 = _$memo3(() => !!props.onReachDossier);
        return () => _c$0() ? (() => {
          var _el$93 = _$createElement3("box"), _el$94 = _$createElement3("text");
          _$insertNode2(_el$93, _el$94);
          _$setProp3(_el$93, "flexDirection", "row");
          _$setProp3(_el$93, "gap", 2);
          _$setProp3(_el$93, "zIndex", 1);
          _$setProp3(_el$93, "onMouseUp", (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            reachDossier();
          });
          _$setProp3(_el$93, "onMouseOver", () => setReachDossierHovered(true));
          _$setProp3(_el$93, "onMouseOut", () => setReachDossierHovered(false));
          _$insert3(_el$93, () => label("reach"), _el$94);
          _$setProp3(_el$94, "wrapMode", "word");
          _$setProp3(_el$94, "flexGrow", 1);
          _$insert3(_el$94, () => `the shas the record quotes, on this line${reachSuffix()}`);
          _$insert3(_el$93, _$createComponent2(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "reach",
            get hovered() {
              return reachDossierHovered();
            },
            width: 6
          }), null);
          _$effect3((_$p) => _$setProp3(_el$94, "fg", theme().text.base, _$p));
          return _el$93;
        })() : null;
      })(), _el$71);
      _$insert3(_el$70, (() => {
        var _c$1 = _$memo3(() => !!props.onSignDossier);
        return () => _c$1() ? (() => {
          var _el$95 = _$createElement3("box"), _el$96 = _$createElement3("text");
          _$insertNode2(_el$95, _el$96);
          _$setProp3(_el$95, "flexDirection", "row");
          _$setProp3(_el$95, "gap", 2);
          _$setProp3(_el$95, "zIndex", 1);
          _$setProp3(_el$95, "onMouseUp", (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            signDossier();
          });
          _$setProp3(_el$95, "onMouseOver", () => setSignDossierHovered(true));
          _$setProp3(_el$95, "onMouseOut", () => setSignDossierHovered(false));
          _$insert3(_el$95, () => label("sign"), _el$96);
          _$setProp3(_el$96, "wrapMode", "word");
          _$setProp3(_el$96, "flexGrow", 1);
          _$insert3(_el$96, () => `the shas the record quotes, signed${signSuffix()}`);
          _$insert3(_el$95, _$createComponent2(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "sign",
            get hovered() {
              return signDossierHovered();
            },
            width: 6
          }), null);
          _$effect3((_$p) => _$setProp3(_el$96, "fg", theme().text.base, _$p));
          return _el$95;
        })() : null;
      })(), _el$71);
      _$insert3(_el$70, (() => {
        var _c$10 = _$memo3(() => !!props.onSealDossier);
        return () => _c$10() ? (() => {
          var _el$97 = _$createElement3("box"), _el$98 = _$createElement3("text");
          _$insertNode2(_el$97, _el$98);
          _$setProp3(_el$97, "flexDirection", "row");
          _$setProp3(_el$97, "gap", 2);
          _$setProp3(_el$97, "zIndex", 1);
          _$setProp3(_el$97, "onMouseUp", (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            sealDossier();
          });
          _$setProp3(_el$97, "onMouseOver", () => setSealDossierHovered(true));
          _$setProp3(_el$97, "onMouseOut", () => setSealDossierHovered(false));
          _$insert3(_el$97, () => label("seal"), _el$98);
          _$setProp3(_el$98, "wrapMode", "word");
          _$setProp3(_el$98, "flexGrow", 1);
          _$insert3(_el$98, () => `the record, sealed into a file${sealSuffix()}`);
          _$insert3(_el$97, _$createComponent2(Affordance, {
            get theme() {
              return theme();
            },
            mono,
            verb: "seal",
            get hovered() {
              return sealDossierHovered();
            },
            width: 6
          }), null);
          _$effect3((_$p) => _$setProp3(_el$98, "fg", theme().text.base, _$p));
          return _el$97;
        })() : null;
      })(), _el$71);
      _$insertNode2(_el$71, _el$72);
      _$setProp3(_el$71, "flexDirection", "row");
      _$setProp3(_el$71, "gap", 2);
      _$setProp3(_el$71, "zIndex", 1);
      _$setProp3(_el$71, "onMouseUp", (event) => {
        if (event.button !== 0)
          return;
        event.stopPropagation();
        toggleFind();
      });
      _$setProp3(_el$71, "onMouseOver", () => setFindHovered(true));
      _$setProp3(_el$71, "onMouseOut", () => setFindHovered(false));
      _$insert3(_el$71, () => label("find"), _el$72);
      _$setProp3(_el$72, "wrapMode", "word");
      _$setProp3(_el$72, "flexGrow", 1);
      _$insert3(_el$72, () => findOpen() ? "hide find" : "find in the record");
      _$insert3(_el$70, _$createComponent2(Show2, {
        get when() {
          return findOpen();
        },
        get children() {
          var _el$73 = _$createElement3("box"), _el$74 = _$createElement3("input"), _el$75 = _$createElement3("text"), _el$76 = _$createElement3("box"), _el$77 = _$createElement3("text");
          _$insertNode2(_el$73, _el$74);
          _$insertNode2(_el$73, _el$75);
          _$insertNode2(_el$73, _el$76);
          _$setProp3(_el$73, "flexDirection", "row");
          _$setProp3(_el$73, "gap", 2);
          _$insert3(_el$73, () => label("query"), _el$74);
          _$use((el) => setFindRef(el), _el$74);
          _$setProp3(_el$74, "flexGrow", 1);
          _$setProp3(_el$74, "placeholder", "type to find...");
          _$setProp3(_el$74, "onInput", (value) => setFindQuery(value));
          _$setProp3(_el$75, "wrapMode", "none");
          _$setProp3(_el$75, "flexShrink", 0);
          _$insert3(_el$75, () => matchLabel(findCount()));
          _$insertNode2(_el$76, _el$77);
          _$setProp3(_el$76, "flexDirection", "row");
          _$setProp3(_el$76, "onMouseUp", (event) => {
            if (event.button !== 0)
              return;
            event.stopPropagation();
            closeFind();
          });
          _$setProp3(_el$76, "onMouseOver", () => setCloseHovered(true));
          _$setProp3(_el$76, "onMouseOut", () => setCloseHovered(false));
          _$insertNode2(_el$77, _$createTextNode2(`close`));
          _$setProp3(_el$77, "wrapMode", "none");
          _$effect3((_p$) => {
            var _v$20 = findCount() > 0 ? theme().text.base : theme().text.faint, _v$21 = findCount() > 0 ? TextAttributes3.BOLD : undefined, _v$22 = closeHovered() ? theme().text.base : theme().text.muted, _v$23 = closeHovered() && mono() ? TextAttributes3.BOLD : undefined;
            _v$20 !== _p$.e && (_p$.e = _$setProp3(_el$75, "fg", _v$20, _p$.e));
            _v$21 !== _p$.t && (_p$.t = _$setProp3(_el$75, "attributes", _v$21, _p$.t));
            _v$22 !== _p$.a && (_p$.a = _$setProp3(_el$77, "fg", _v$22, _p$.a));
            _v$23 !== _p$.o && (_p$.o = _$setProp3(_el$77, "attributes", _v$23, _p$.o));
            return _p$;
          }, {
            e: undefined,
            t: undefined,
            a: undefined,
            o: undefined
          });
          return _el$73;
        }
      }), _el$79);
      _$insertNode2(_el$79, _el$81);
      _$setProp3(_el$79, "flexDirection", "row");
      _$setProp3(_el$79, "gap", 2);
      _$insert3(_el$79, _$createComponent2(Show2, {
        get when() {
          return props.onCopyDossierSection;
        },
        get children() {
          var _el$80 = _$createElement3("box");
          _$setProp3(_el$80, "flexDirection", "column");
          _$setProp3(_el$80, "gap", 0);
          _$setProp3(_el$80, "flexShrink", 0);
          _$setProp3(_el$80, "width", 14);
          _$insert3(_el$80, _$createComponent2(For2, {
            get each() {
              return outline();
            },
            children: (entry) => {
              const ack = () => rowAck(`section:${entry.id}`, copied(), failed(), ascii ? "+ copied" : "\u2713 copied");
              return (() => {
                var _el$99 = _$createElement3("box"), _el$100 = _$createElement3("text");
                _$insertNode2(_el$99, _el$100);
                _$setProp3(_el$99, "flexDirection", "row");
                _$setProp3(_el$99, "gap", 1);
                _$setProp3(_el$99, "flexShrink", 0);
                _$setProp3(_el$99, "width", 14);
                _$setProp3(_el$99, "onMouseUp", (event) => {
                  if (event.button !== 0)
                    return;
                  event.stopPropagation();
                  copySection(entry);
                });
                _$setProp3(_el$100, "wrapMode", "none");
                _$insert3(_el$100, () => ack() ?? entry.label);
                _$effect3((_p$) => {
                  var _v$24 = ack() !== null ? theme().text.base : theme().text.faint, _v$25 = ack() !== null ? TextAttributes3.BOLD : undefined;
                  _v$24 !== _p$.e && (_p$.e = _$setProp3(_el$100, "fg", _v$24, _p$.e));
                  _v$25 !== _p$.t && (_p$.t = _$setProp3(_el$100, "attributes", _v$25, _p$.t));
                  return _p$;
                }, {
                  e: undefined,
                  t: undefined
                });
                return _el$99;
              })();
            }
          }));
          return _el$80;
        }
      }), _el$81);
      _$setProp3(_el$81, "flexDirection", "column");
      _$setProp3(_el$81, "gap", 0);
      _$insert3(_el$81, _$createComponent2(For2, {
        get each() {
          return dossierRows();
        },
        children: (line, i) => dossierRow(line, i())
      }));
      _$effect3((_$p) => _$setProp3(_el$72, "fg", findOpen() || findHovered() ? theme().text.base : theme().text.faint, _$p));
      return _el$70;
    }
  });
  return (() => {
    var _el$101 = _$createElement3("box");
    _$setProp3(_el$101, "flexDirection", "column");
    _$setProp3(_el$101, "gap", 0);
    _$insert3(_el$101, _$createComponent2(Show2, {
      get when() {
        return props.noticeStale?.();
      },
      get children() {
        var _el$102 = _$createElement3("text");
        _$insertNode2(_el$102, _$createTextNode2(`snapshot unavailable - showing last known state`));
        _$setProp3(_el$102, "wrapMode", "word");
        _$effect3((_$p) => _$setProp3(_el$102, "fg", theme().text.faint, _$p));
        return _el$102;
      }
    }), null);
    _$insert3(_el$101, _$createComponent2(Show2, {
      get when() {
        return g();
      },
      get fallback() {
        return (() => {
          var _el$104 = _$createElement3("text");
          _$setProp3(_el$104, "wrapMode", "word");
          _$insert3(_el$104, () => props.fallback);
          _$effect3((_$p) => _$setProp3(_el$104, "fg", theme().text.base, _$p));
          return _el$104;
        })();
      },
      children: (goal) => (() => {
        var _el$105 = _$createElement3("box");
        _$setProp3(_el$105, "flexDirection", "column");
        _$setProp3(_el$105, "gap", 1);
        _$setProp3(_el$105, "paddingRight", 1);
        _$insert3(_el$105, () => renderOverview(goal), null);
        _$insert3(_el$105, () => renderLedger(goal), null);
        _$insert3(_el$105, () => renderDossier(goal), null);
        _$insert3(_el$105, () => renderHistory(goal), null);
        _$insert3(_el$105, renderElsewhere, null);
        return _el$105;
      })()
    }), null);
    return _el$101;
  })();
};

// src/tui/hud/card.tsx
import { createElement as _$createElement4, setProp as _$setProp4, memo as _$memo4, insert as _$insert4, createComponent as _$createComponent3, insertNode as _$insertNode3, effect as _$effect4, createTextNode as _$createTextNode3 } from "@opentui/solid";
import { TextAttributes as TextAttributes4 } from "@opentui/core";
import { createSignal as createSignal3, Show as Show3 } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
var stateWord2 = (goal) => goal.status === "active" ? activityWord(goal) : goal.status;
var CONTEXT_MENU_ROWS = 6;
var CARD_VERTICAL_PADDING = 2;
var CARD_WIDTH_MIN = 52;
var CARD_WIDTH_MAX = 88;
var cardWidth = (terminalWidth) => {
  if (Number.isNaN(terminalWidth))
    return 64;
  const fitted = Math.floor(terminalWidth) - 16;
  return Math.max(CARD_WIDTH_MIN, Math.min(CARD_WIDTH_MAX, fitted));
};
var remediationWidth = (width) => Math.max(24, Math.floor(width) - 16);
var spendWidth = (width) => Math.max(5, Math.floor(width) - 16);
var conditionWidth = (width) => Math.max(20, Math.floor(width) - 25);
var cardRowPlan = (goal, contextOpen = false, maxRows = Number.POSITIVE_INFINITY, width = 64) => {
  const remediation = remediationFor(goal);
  const remediationWanted = Boolean(remediation);
  const remediationRows = remediation ? wrapLines(remediation.text, remediationWidth(width)) : 0;
  const hintAvailable = Boolean(evaluatorHint(goal));
  const spendAvailable = Boolean(goal.spend);
  const contextAvailable = goal.contextSize !== undefined;
  const whyAvailable = Boolean(goal.reason && goal.reason.trim());
  const lastAvailable = Boolean(lastVerdict(goal.history ?? []));
  const menu = contextOpen ? CONTEXT_MENU_ROWS : 0;
  const fit = (hint, spend, context, why, last, fix) => CARD_VERTICAL_PADDING + 4 + (spend && spendAvailable ? 1 : 0) + (context && contextAvailable ? 1 : 0) + (why && whyAvailable ? 1 : 0) + (last && lastAvailable ? 1 : 0) + (fix ? remediationRows : 0) + (hint && hintAvailable ? 1 : 0) + menu;
  let hint = hintAvailable, spend = spendAvailable, context = contextAvailable, why = whyAvailable, last = lastAvailable, fix = remediationWanted;
  let rows = fit(hint, spend, context, why, last, fix);
  if (rows <= maxRows)
    return {
      rows,
      hint,
      spend,
      context,
      why,
      last,
      remediation: fix
    };
  hint = false;
  rows = fit(hint, spend, context, why, last, fix);
  if (rows <= maxRows)
    return {
      rows,
      hint,
      spend,
      context,
      why,
      last,
      remediation: fix
    };
  spend = false;
  rows = fit(hint, spend, context, why, last, fix);
  if (rows <= maxRows)
    return {
      rows,
      hint,
      spend,
      context,
      why,
      last,
      remediation: fix
    };
  context = false;
  rows = fit(hint, spend, context, why, last, fix);
  if (rows <= maxRows)
    return {
      rows,
      hint,
      spend,
      context,
      why,
      last,
      remediation: fix
    };
  why = false;
  rows = fit(hint, spend, context, why, last, fix);
  if (rows <= maxRows)
    return {
      rows,
      hint,
      spend,
      context,
      why,
      last,
      remediation: fix
    };
  last = false;
  rows = fit(hint, spend, context, why, last, fix);
  if (rows <= maxRows)
    return {
      rows,
      hint,
      spend,
      context,
      why,
      last,
      remediation: fix
    };
  fix = false;
  rows = fit(hint, spend, context, why, last, fix);
  return {
    rows,
    hint,
    spend,
    context,
    why,
    last,
    remediation: fix
  };
};
var hudCardRows = (goal, contextOpen = false, maxRows = Number.POSITIVE_INFINITY, width = 64) => cardRowPlan(goal, contextOpen, maxRows, width).rows;
var pinBudget = (terminalWidth, pillText, reservedCells = 0) => Math.floor(terminalWidth) - cellWidth(pillText) - cellWidth(PIN_PREFIX) - 1 - 2 - (Number.isFinite(reservedCells) ? Math.max(0, Math.floor(reservedCells)) : 0);
var DIALOG_FOOTER_FULL_HINT = "up/down scroll \xB7 pgup/pgdn \xB7 home/end \xB7 p pin \xB7 c copy \xB7 x older";
var DIALOG_FOOTER_SHORT_HINT = "up/down scroll \xB7 p pin \xB7 c copy \xB7 x older";
var footerCopyLabel = (copied, roomy, ascii = false) => copied ? ascii ? "+ copied" : "\u2713 copied" : roomy ? "copy condition" : "copy";
var footerPinLabel = (pinned, roomy) => pinned ? roomy ? "unpin condition" : "unpin" : roomy ? "pin condition" : "pin";
var footerButtonCells = (label) => cellWidth(label) + 4;
var footerClearLabel = (roomy) => roomy ? "clear goal" : "clear";
var dialogFooterTier = (width, copied, pinned) => {
  const budget = Math.floor(width) - 2;
  const buttons = (roomy) => footerButtonCells(footerCopyLabel(copied, roomy)) + footerButtonCells(footerPinLabel(pinned, roomy)) + footerButtonCells(footerClearLabel(roomy)) + 4;
  return {
    wide: cellWidth(DIALOG_FOOTER_FULL_HINT) + buttons(true) <= budget,
    roomy: cellWidth(DIALOG_FOOTER_SHORT_HINT) + buttons(true) <= budget
  };
};
var DialogFooter = (props) => {
  const dimensions = useTerminalDimensions();
  const ascii = () => motionDisabled(process.env) || props.mono === true;
  const tier = () => dialogFooterTier(dimensions().width, props.copied(), props.pinned());
  const wide = () => tier().wide;
  const roomy = () => tier().wide || tier().roomy;
  return (() => {
    var _el$ = _$createElement4("box"), _el$2 = _$createElement4("text"), _el$3 = _$createElement4("box");
    _$insertNode3(_el$, _el$2);
    _$insertNode3(_el$, _el$3);
    _$setProp4(_el$, "flexDirection", "row");
    _$setProp4(_el$, "gap", 1);
    _$setProp4(_el$2, "wrapMode", "none");
    _$insert4(_el$2, () => wide() ? DIALOG_FOOTER_FULL_HINT : DIALOG_FOOTER_SHORT_HINT);
    _$setProp4(_el$3, "flexGrow", 1);
    _$insert4(_el$, _$createComponent3(HudButton, {
      get theme() {
        return props.theme;
      },
      get label() {
        return footerCopyLabel(props.copied(), roomy(), ascii());
      },
      get mono() {
        return props.mono;
      },
      get onPress() {
        return props.onCopy;
      }
    }), null);
    _$insert4(_el$, _$createComponent3(HudButton, {
      get theme() {
        return props.theme;
      },
      get label() {
        return footerPinLabel(props.pinned(), roomy());
      },
      get mono() {
        return props.mono;
      },
      get onPress() {
        return props.onTogglePin;
      }
    }), null);
    _$insert4(_el$, _$createComponent3(HudButton, {
      get theme() {
        return props.theme;
      },
      get label() {
        return footerClearLabel(roomy());
      },
      get mono() {
        return props.mono;
      },
      get onPress() {
        return props.onClear;
      }
    }), null);
    _$effect4((_$p) => _$setProp4(_el$2, "fg", props.theme.text.faint, _$p));
    return _el$;
  })();
};
var HudButton = (props) => {
  const [hovered, setHovered] = createSignal3(false);
  const mono = () => props.mono === true;
  return (() => {
    var _el$4 = _$createElement4("box"), _el$5 = _$createElement4("text");
    _$insertNode3(_el$4, _el$5);
    _$setProp4(_el$4, "flexDirection", "row");
    _$setProp4(_el$4, "flexShrink", 0);
    _$setProp4(_el$4, "height", 1);
    _$setProp4(_el$4, "onMouseOver", () => setHovered(true));
    _$setProp4(_el$4, "onMouseOut", () => setHovered(false));
    _$setProp4(_el$4, "onMouseUp", (event) => {
      if (event.button !== 0)
        return;
      event.stopPropagation();
      try {
        props.onPress();
      } catch {}
    });
    _$setProp4(_el$5, "wrapMode", "none");
    _$insert4(_el$5, () => `[${props.label}]`);
    _$effect4((_p$) => {
      var _v$ = props.flushLeft === true ? 0 : 1, _v$2 = props.flushRight === true ? 0 : 1, _v$3 = !mono() && hovered() ? props.theme.background?.raised?.high : undefined, _v$4 = hovered() ? props.theme.text.base : props.theme.text.muted, _v$5 = mono() && hovered() ? TextAttributes4.BOLD : undefined;
      _v$ !== _p$.e && (_p$.e = _$setProp4(_el$4, "paddingLeft", _v$, _p$.e));
      _v$2 !== _p$.t && (_p$.t = _$setProp4(_el$4, "paddingRight", _v$2, _p$.t));
      _v$3 !== _p$.a && (_p$.a = _$setProp4(_el$4, "backgroundColor", _v$3, _p$.a));
      _v$4 !== _p$.o && (_p$.o = _$setProp4(_el$5, "fg", _v$4, _p$.o));
      _v$5 !== _p$.i && (_p$.i = _$setProp4(_el$5, "attributes", _v$5, _p$.i));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined,
      o: undefined,
      i: undefined
    });
    return _el$4;
  })();
};
var HudMenuRow = (props) => {
  const [hovered, setHovered] = createSignal3(false);
  const mono = () => props.mono === true;
  const enabled = () => props.enabled !== false;
  const active = () => enabled() && (hovered() || props.selected === true);
  const fg = () => !enabled() ? props.theme.text.faint : props.danger ? props.theme.text.feedback.warning.base : active() ? props.theme.text.base : props.theme.text.muted;
  return (() => {
    var _el$6 = _$createElement4("box"), _el$7 = _$createElement4("text"), _el$8 = _$createElement4("text");
    _$insertNode3(_el$6, _el$7);
    _$insertNode3(_el$6, _el$8);
    _$setProp4(_el$6, "flexDirection", "row");
    _$setProp4(_el$6, "gap", 1);
    _$setProp4(_el$6, "height", 1);
    _$setProp4(_el$6, "onMouseOver", () => enabled() && setHovered(true));
    _$setProp4(_el$6, "onMouseOut", () => setHovered(false));
    _$setProp4(_el$6, "onMouseUp", (event) => {
      if (event.button !== 0)
        return;
      if (!enabled())
        return;
      event.stopPropagation();
      try {
        props.onPress();
      } catch {}
    });
    _$setProp4(_el$7, "wrapMode", "none");
    _$setProp4(_el$7, "flexShrink", 0);
    _$setProp4(_el$7, "width", LABEL);
    _$insert4(_el$7, () => props.gutter);
    _$setProp4(_el$8, "wrapMode", "none");
    _$insert4(_el$8, () => props.text);
    _$effect4((_p$) => {
      var _v$6 = !mono() && active() ? props.theme.background?.raised?.high : undefined, _v$7 = props.theme.text.faint, _v$8 = fg(), _v$9 = mono() && active() ? TextAttributes4.BOLD : undefined;
      _v$6 !== _p$.e && (_p$.e = _$setProp4(_el$6, "backgroundColor", _v$6, _p$.e));
      _v$7 !== _p$.t && (_p$.t = _$setProp4(_el$7, "fg", _v$7, _p$.t));
      _v$8 !== _p$.a && (_p$.a = _$setProp4(_el$8, "fg", _v$8, _p$.a));
      _v$9 !== _p$.o && (_p$.o = _$setProp4(_el$8, "attributes", _v$9, _p$.o));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined,
      o: undefined
    });
    return _el$6;
  })();
};
var HudCard = (props) => {
  const theme = () => props.theme;
  const mono = () => props.mono === true;
  const ascii = () => motionDisabled(process.env) || mono();
  const g = () => props.goal;
  const dimensions = useTerminalDimensions();
  const width = () => props.width ?? cardWidth(dimensions().width);
  const conditionCells = () => conditionWidth(width());
  const [conditionHovered, setConditionHovered] = createSignal3(false);
  const [whyHovered, setWhyHovered] = createSignal3(false);
  const looped = () => Boolean(g().loopEnabled);
  const cap = () => {
    const max = g().loopMaxLoops;
    return typeof max === "number" && max > 0 ? `/${max}` : "";
  };
  const iteration = () => Math.max(1, g().loopIteration ?? completedIterationCount(g()) + 1);
  const pips = () => looped() ? renderPips(completedIterationCount(g()), g().loopMaxLoops, mono()) : "";
  const title = () => looped() ? `${goalGlyph(ascii())} /loop \xB7 v${iteration()}${cap()}` : `${goalGlyph(ascii())} /goal`;
  const borderColor = () => borderAccentColor(theme(), g().status, {
    hot: isCompactHot(g()),
    stuck: isRetryStuck(g())
  }, mono());
  const turns = () => g().turns;
  const stateColor = () => stateAccentColor(theme(), g().status, isRetryStuck(g()), mono());
  const last = () => lastVerdict(g().history ?? []);
  const whyReason = () => g().reason?.replace(/\s+/g, " ").trim() ?? "";
  const turnsSince = () => {
    const entry = last();
    return entry ? turnsSinceVerdict(turns(), entry.turn) : 0;
  };
  const plan = () => cardRowPlan(g(), props.contextOpen === true, props.maxRows ?? Number.POSITIVE_INFINITY, width());
  const remediation = () => remediationFor(g());
  const hint = () => plan().hint ? evaluatorHint(g()) : undefined;
  const latestSummary = () => g().loopHistory?.at(-1)?.summary;
  const copyCondition = () => {
    try {
      props.onCopyCondition(g().condition);
    } catch {}
  };
  const menuAction = (run) => () => {
    run();
    try {
      props.onCloseMenu?.();
    } catch {}
  };
  return (() => {
    var _el$9 = _$createElement4("box"), _el$0 = _$createElement4("box"), _el$1 = _$createElement4("text"), _el$10 = _$createElement4("box"), _el$11 = _$createElement4("text"), _el$13 = _$createElement4("text"), _el$14 = _$createElement4("box"), _el$15 = _$createElement4("text"), _el$17 = _$createElement4("text"), _el$18 = _$createElement4("text"), _el$20 = _$createElement4("box"), _el$21 = _$createElement4("box");
    _$insertNode3(_el$9, _el$0);
    _$insertNode3(_el$9, _el$10);
    _$insertNode3(_el$9, _el$14);
    _$insertNode3(_el$9, _el$20);
    _$setProp4(_el$9, "flexDirection", "column");
    _$setProp4(_el$9, "flexShrink", 0);
    _$setProp4(_el$9, "border", ["left"]);
    _$setProp4(_el$9, "borderStyle", "single");
    _$setProp4(_el$9, "paddingLeft", 2);
    _$setProp4(_el$9, "paddingRight", 2);
    _$setProp4(_el$9, "paddingTop", 1);
    _$setProp4(_el$9, "paddingBottom", 1);
    _$setProp4(_el$9, "onMouseUp", (event) => {
      if (event.button === 2) {
        try {
          props.onToggleContext?.();
        } catch {}
      }
    });
    _$insertNode3(_el$0, _el$1);
    _$setProp4(_el$0, "flexDirection", "row");
    _$setProp4(_el$0, "height", 1);
    _$setProp4(_el$0, "flexShrink", 0);
    _$setProp4(_el$0, "gap", 1);
    _$setProp4(_el$1, "wrapMode", "none");
    _$setProp4(_el$1, "flexShrink", 0);
    _$insert4(_el$1, title);
    _$insertNode3(_el$10, _el$11);
    _$insertNode3(_el$10, _el$13);
    _$setProp4(_el$10, "flexDirection", "row");
    _$setProp4(_el$10, "gap", 1);
    _$setProp4(_el$10, "onMouseUp", (event) => {
      if (event.button !== 0)
        return;
      event.stopPropagation();
      copyCondition();
    });
    _$setProp4(_el$10, "onMouseOver", () => setConditionHovered(true));
    _$setProp4(_el$10, "onMouseOut", () => setConditionHovered(false));
    _$insertNode3(_el$11, _$createTextNode3(`condition`));
    _$setProp4(_el$11, "wrapMode", "none");
    _$setProp4(_el$11, "flexShrink", 0);
    _$setProp4(_el$11, "width", LABEL);
    _$setProp4(_el$13, "wrapMode", "none");
    _$setProp4(_el$13, "flexGrow", 1);
    _$insert4(_el$13, () => truncate(g().condition, conditionCells(), ascii() ? "..." : "\u2026"));
    _$insert4(_el$10, _$createComponent3(Affordance, {
      get theme() {
        return theme();
      },
      mono,
      verb: "copy",
      get hovered() {
        return conditionHovered();
      }
    }), null);
    _$insertNode3(_el$14, _el$15);
    _$insertNode3(_el$14, _el$17);
    _$insertNode3(_el$14, _el$18);
    _$setProp4(_el$14, "flexDirection", "row");
    _$setProp4(_el$14, "gap", 1);
    _$insertNode3(_el$15, _$createTextNode3(`now`));
    _$setProp4(_el$15, "wrapMode", "none");
    _$setProp4(_el$15, "flexShrink", 0);
    _$setProp4(_el$15, "width", LABEL);
    _$setProp4(_el$17, "wrapMode", "none");
    _$insert4(_el$17, () => stateWord2(g()));
    _$setProp4(_el$18, "wrapMode", "none");
    _$insert4(_el$18, () => `${looped() ? `v${iteration()}${cap()}${pips() ? ` ${pips()}` : ""} \xB7 ` : ""}${turns()} turn${turns() === 1 ? "" : "s"} \xB7 ${formatDurationCoarse(props.elapsedMs())}`);
    _$insert4(_el$14, _$createComponent3(Show3, {
      get when() {
        return _$memo4(() => !!looped())() && (g().reanchorCount ?? 0) > 0;
      },
      get children() {
        var _el$19 = _$createElement4("text");
        _$setProp4(_el$19, "wrapMode", "none");
        _$setProp4(_el$19, "flexShrink", 0);
        _$insert4(_el$19, (() => {
          var _c$ = _$memo4(() => !!ascii());
          return () => _c$() ? ` \xB7 re-anchor ${g().reanchorCount}` : ` \xB7 \u27F2 ${g().reanchorCount}`;
        })());
        _$effect4((_$p) => _$setProp4(_el$19, "fg", theme().text.faint, _$p));
        return _el$19;
      }
    }), null);
    _$insert4(_el$14, _$createComponent3(Show3, {
      get when() {
        return flowBadge(g(), ascii());
      },
      children: (badge) => (() => {
        var _el$23 = _$createElement4("text");
        _$setProp4(_el$23, "wrapMode", "none");
        _$setProp4(_el$23, "flexShrink", 0);
        _$insert4(_el$23, () => ` \xB7 ${badge()}`);
        _$effect4((_p$) => {
          var _v$19 = mono() ? theme().text.base : theme().text.feedback.info.base, _v$20 = mono() ? undefined : TextAttributes4.BOLD;
          _v$19 !== _p$.e && (_p$.e = _$setProp4(_el$23, "fg", _v$19, _p$.e));
          _v$20 !== _p$.t && (_p$.t = _$setProp4(_el$23, "attributes", _v$20, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$23;
      })()
    }), null);
    _$insert4(_el$9, _$createComponent3(Show3, {
      get when() {
        return _$memo4(() => !!plan().spend)() ? g().spend : undefined;
      },
      children: (spend) => (() => {
        var _el$24 = _$createElement4("box"), _el$25 = _$createElement4("text"), _el$27 = _$createElement4("text");
        _$insertNode3(_el$24, _el$25);
        _$insertNode3(_el$24, _el$27);
        _$setProp4(_el$24, "flexDirection", "row");
        _$setProp4(_el$24, "gap", 1);
        _$insertNode3(_el$25, _$createTextNode3(`spend`));
        _$setProp4(_el$25, "wrapMode", "none");
        _$setProp4(_el$25, "flexShrink", 0);
        _$setProp4(_el$25, "width", LABEL);
        _$setProp4(_el$27, "wrapMode", "none");
        _$insert4(_el$27, () => formatSpend(spend(), spendWidth(width())));
        _$effect4((_p$) => {
          var _v$21 = theme().text.faint, _v$22 = theme().text.muted;
          _v$21 !== _p$.e && (_p$.e = _$setProp4(_el$25, "fg", _v$21, _p$.e));
          _v$22 !== _p$.t && (_p$.t = _$setProp4(_el$27, "fg", _v$22, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$24;
      })()
    }), _el$20);
    _$insert4(_el$9, _$createComponent3(Show3, {
      get when() {
        return _$memo4(() => !!plan().context)() && g().contextSize !== undefined;
      },
      get children() {
        return (() => {
          const size = () => g().contextSize;
          const capacity = () => g().contextLimit ?? g().compactAtTokens;
          const meter = () => contextMeter(size(), capacity(), CONTEXT_BAR_CELLS, ascii());
          const hot = () => meter().hot;
          const barFg = () => mono() ? theme().text.base : hot() ? theme().text.feedback.warning.base : theme().text.feedback.info.base;
          const trailFg = () => mono() ? theme().text.muted : hot() ? theme().text.feedback.warning.base : theme().text.muted;
          const marker = () => compactMarker(g().loopCompact, ascii());
          return _$createComponent3(Show3, {
            get when() {
              return capacity() !== undefined;
            },
            get fallback() {
              return (() => {
                var _el$33 = _$createElement4("box"), _el$34 = _$createElement4("text"), _el$36 = _$createElement4("text");
                _$insertNode3(_el$33, _el$34);
                _$insertNode3(_el$33, _el$36);
                _$setProp4(_el$33, "flexDirection", "row");
                _$setProp4(_el$33, "gap", 1);
                _$insertNode3(_el$34, _$createTextNode3(`context`));
                _$setProp4(_el$34, "wrapMode", "none");
                _$setProp4(_el$34, "flexShrink", 0);
                _$setProp4(_el$34, "width", LABEL);
                _$setProp4(_el$36, "wrapMode", "none");
                _$insert4(_el$36, () => `~${formatTokens(size())} tokens`);
                _$insert4(_el$33, _$createComponent3(Show3, {
                  get when() {
                    return marker();
                  },
                  children: (m) => (() => {
                    var _el$37 = _$createElement4("text");
                    _$setProp4(_el$37, "wrapMode", "none");
                    _$setProp4(_el$37, "flexShrink", 0);
                    _$insert4(_el$37, () => `\xB7 ${m().text}`);
                    _$effect4((_$p) => _$setProp4(_el$37, "fg", compactMarkerFg(theme(), m().tone, mono()), _$p));
                    return _el$37;
                  })()
                }), null);
                _$effect4((_p$) => {
                  var _v$26 = theme().text.faint, _v$27 = theme().text.muted;
                  _v$26 !== _p$.e && (_p$.e = _$setProp4(_el$34, "fg", _v$26, _p$.e));
                  _v$27 !== _p$.t && (_p$.t = _$setProp4(_el$36, "fg", _v$27, _p$.t));
                  return _p$;
                }, {
                  e: undefined,
                  t: undefined
                });
                return _el$33;
              })();
            },
            get children() {
              var _el$28 = _$createElement4("box"), _el$29 = _$createElement4("text"), _el$31 = _$createElement4("text"), _el$32 = _$createElement4("text");
              _$insertNode3(_el$28, _el$29);
              _$insertNode3(_el$28, _el$31);
              _$insertNode3(_el$28, _el$32);
              _$setProp4(_el$28, "flexDirection", "row");
              _$setProp4(_el$28, "gap", 1);
              _$insertNode3(_el$29, _$createTextNode3(`context`));
              _$setProp4(_el$29, "wrapMode", "none");
              _$setProp4(_el$29, "flexShrink", 0);
              _$setProp4(_el$29, "width", LABEL);
              _$setProp4(_el$31, "wrapMode", "none");
              _$setProp4(_el$31, "flexShrink", 0);
              _$insert4(_el$31, () => meter().text);
              _$setProp4(_el$32, "wrapMode", "none");
              _$insert4(_el$32, () => `~${formatTokens(size())} of ${formatTokens(capacity())} \xB7 ${meter().pct}%`);
              _$insert4(_el$28, _$createComponent3(Show3, {
                get when() {
                  return marker();
                },
                children: (m) => (() => {
                  var _el$38 = _$createElement4("text");
                  _$setProp4(_el$38, "wrapMode", "none");
                  _$setProp4(_el$38, "flexShrink", 0);
                  _$insert4(_el$38, () => `\xB7 ${m().text}`);
                  _$effect4((_$p) => _$setProp4(_el$38, "fg", compactMarkerFg(theme(), m().tone, mono()), _$p));
                  return _el$38;
                })()
              }), null);
              _$effect4((_p$) => {
                var _v$23 = theme().text.faint, _v$24 = barFg(), _v$25 = trailFg();
                _v$23 !== _p$.e && (_p$.e = _$setProp4(_el$29, "fg", _v$23, _p$.e));
                _v$24 !== _p$.t && (_p$.t = _$setProp4(_el$31, "fg", _v$24, _p$.t));
                _v$25 !== _p$.a && (_p$.a = _$setProp4(_el$32, "fg", _v$25, _p$.a));
                return _p$;
              }, {
                e: undefined,
                t: undefined,
                a: undefined
              });
              return _el$28;
            }
          });
        })();
      }
    }), _el$20);
    _$insert4(_el$9, _$createComponent3(Show3, {
      get when() {
        return hint();
      },
      children: (h) => (() => {
        var _el$39 = _$createElement4("box"), _el$40 = _$createElement4("text"), _el$42 = _$createElement4("text");
        _$insertNode3(_el$39, _el$40);
        _$insertNode3(_el$39, _el$42);
        _$setProp4(_el$39, "flexDirection", "row");
        _$setProp4(_el$39, "gap", 1);
        _$insertNode3(_el$40, _$createTextNode3(`hint`));
        _$setProp4(_el$40, "wrapMode", "none");
        _$setProp4(_el$40, "flexShrink", 0);
        _$setProp4(_el$40, "width", LABEL);
        _$setProp4(_el$42, "wrapMode", "none");
        _$setProp4(_el$42, "flexGrow", 1);
        _$insert4(_el$42, () => h().card);
        _$effect4((_p$) => {
          var _v$28 = theme().text.faint, _v$29 = theme().text.muted;
          _v$28 !== _p$.e && (_p$.e = _$setProp4(_el$40, "fg", _v$28, _p$.e));
          _v$29 !== _p$.t && (_p$.t = _$setProp4(_el$42, "fg", _v$29, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$39;
      })()
    }), _el$20);
    _$insert4(_el$9, _$createComponent3(Show3, {
      get when() {
        return _$memo4(() => !!plan().last)() && last();
      },
      children: (entry) => (() => {
        var _el$43 = _$createElement4("box"), _el$44 = _$createElement4("text"), _el$46 = _$createElement4("text"), _el$47 = _$createElement4("text");
        _$insertNode3(_el$43, _el$44);
        _$insertNode3(_el$43, _el$46);
        _$insertNode3(_el$43, _el$47);
        _$setProp4(_el$43, "flexDirection", "row");
        _$setProp4(_el$43, "gap", 1);
        _$insertNode3(_el$44, _$createTextNode3(`last`));
        _$setProp4(_el$44, "wrapMode", "none");
        _$setProp4(_el$44, "flexShrink", 0);
        _$setProp4(_el$44, "width", LABEL);
        _$setProp4(_el$46, "wrapMode", "none");
        _$setProp4(_el$46, "flexShrink", 0);
        _$insert4(_el$46, () => verdictEntryGlyph(entry(), ascii()));
        _$setProp4(_el$47, "wrapMode", "none");
        _$insert4(_el$47, () => `${entry().verdict.replace("_", " ")}${turnsSince() === 0 ? " \xB7 this turn" : ` \xB7 ${turnsSince()} turn${turnsSince() === 1 ? "" : "s"} since`}`);
        _$effect4((_p$) => {
          var _v$30 = theme().text.faint, _v$31 = verdictEntryAccentColor(theme(), entry(), mono()), _v$32 = TextAttributes4.BOLD, _v$33 = theme().text.muted;
          _v$30 !== _p$.e && (_p$.e = _$setProp4(_el$44, "fg", _v$30, _p$.e));
          _v$31 !== _p$.t && (_p$.t = _$setProp4(_el$46, "fg", _v$31, _p$.t));
          _v$32 !== _p$.a && (_p$.a = _$setProp4(_el$46, "attributes", _v$32, _p$.a));
          _v$33 !== _p$.o && (_p$.o = _$setProp4(_el$47, "fg", _v$33, _p$.o));
          return _p$;
        }, {
          e: undefined,
          t: undefined,
          a: undefined,
          o: undefined
        });
        return _el$43;
      })()
    }), _el$20);
    _$insert4(_el$9, _$createComponent3(Show3, {
      get when() {
        return _$memo4(() => !!plan().why)() && whyReason();
      },
      get children() {
        return (() => {
          const copyable = () => Boolean(props.onCopyReason);
          return (() => {
            var _el$48 = _$createElement4("box"), _el$49 = _$createElement4("text"), _el$51 = _$createElement4("text");
            _$insertNode3(_el$48, _el$49);
            _$insertNode3(_el$48, _el$51);
            _$setProp4(_el$48, "flexDirection", "row");
            _$setProp4(_el$48, "gap", 1);
            _$insertNode3(_el$49, _$createTextNode3(`why`));
            _$setProp4(_el$49, "wrapMode", "none");
            _$setProp4(_el$49, "flexShrink", 0);
            _$setProp4(_el$49, "width", LABEL);
            _$setProp4(_el$51, "wrapMode", "none");
            _$setProp4(_el$51, "flexGrow", 1);
            _$insert4(_el$51, () => truncate(whyReason(), conditionCells(), ascii() ? "..." : "\u2026"));
            _$insert4(_el$48, (() => {
              var _c$2 = _$memo4(() => !!copyable());
              return () => _c$2() ? _$createComponent3(Affordance, {
                get theme() {
                  return theme();
                },
                mono,
                verb: "copy",
                get hovered() {
                  return whyHovered();
                }
              }) : null;
            })(), null);
            _$effect4((_p$) => {
              var _v$34 = copyable() ? (event) => {
                if (event.button !== 0)
                  return;
                event.stopPropagation();
                props.onCopyReason?.(whyReason());
              } : undefined, _v$35 = copyable() ? () => setWhyHovered(true) : undefined, _v$36 = copyable() ? () => setWhyHovered(false) : undefined, _v$37 = theme().text.faint, _v$38 = theme().text.muted;
              _v$34 !== _p$.e && (_p$.e = _$setProp4(_el$48, "onMouseUp", _v$34, _p$.e));
              _v$35 !== _p$.t && (_p$.t = _$setProp4(_el$48, "onMouseOver", _v$35, _p$.t));
              _v$36 !== _p$.a && (_p$.a = _$setProp4(_el$48, "onMouseOut", _v$36, _p$.a));
              _v$37 !== _p$.o && (_p$.o = _$setProp4(_el$49, "fg", _v$37, _p$.o));
              _v$38 !== _p$.i && (_p$.i = _$setProp4(_el$51, "fg", _v$38, _p$.i));
              return _p$;
            }, {
              e: undefined,
              t: undefined,
              a: undefined,
              o: undefined,
              i: undefined
            });
            return _el$48;
          })();
        })();
      }
    }), _el$20);
    _$insert4(_el$9, _$createComponent3(Show3, {
      get when() {
        return _$memo4(() => !!plan().remediation)() && remediation();
      },
      children: (fix) => (() => {
        var _el$52 = _$createElement4("box"), _el$53 = _$createElement4("text"), _el$55 = _$createElement4("text");
        _$insertNode3(_el$52, _el$53);
        _$insertNode3(_el$52, _el$55);
        _$setProp4(_el$52, "flexDirection", "row");
        _$setProp4(_el$52, "gap", 1);
        _$insertNode3(_el$53, _$createTextNode3(`fix`));
        _$setProp4(_el$53, "wrapMode", "none");
        _$setProp4(_el$53, "flexShrink", 0);
        _$setProp4(_el$53, "width", LABEL);
        _$setProp4(_el$55, "wrapMode", "word");
        _$setProp4(_el$55, "flexGrow", 1);
        _$insert4(_el$55, () => fix().text);
        _$effect4((_p$) => {
          var _v$39 = fixAccentColor(theme(), fix().tone === "error" ? "error" : "warning", mono()), _v$40 = fixAccentColor(theme(), fix().tone === "error" ? "error" : "warning", mono());
          _v$39 !== _p$.e && (_p$.e = _$setProp4(_el$53, "fg", _v$39, _p$.e));
          _v$40 !== _p$.t && (_p$.t = _$setProp4(_el$55, "fg", _v$40, _p$.t));
          return _p$;
        }, {
          e: undefined,
          t: undefined
        });
        return _el$52;
      })()
    }), _el$20);
    _$insertNode3(_el$20, _el$21);
    _$setProp4(_el$20, "flexDirection", "row");
    _$setProp4(_el$20, "gap", 1);
    _$setProp4(_el$20, "marginTop", 0);
    _$insert4(_el$20, _$createComponent3(HudButton, {
      get theme() {
        return theme();
      },
      label: "details",
      get mono() {
        return mono();
      },
      flushLeft: true,
      get onPress() {
        return props.onDetails;
      }
    }), _el$21);
    _$insert4(_el$20, _$createComponent3(Show3, {
      get when() {
        return props.onTogglePin;
      },
      get children() {
        return _$createComponent3(HudButton, {
          get theme() {
            return theme();
          },
          get label() {
            return props.pinned ? "unpin" : "pin";
          },
          get mono() {
            return mono();
          },
          onPress: () => props.onTogglePin?.()
        });
      }
    }), _el$21);
    _$insert4(_el$20, _$createComponent3(HudButton, {
      get theme() {
        return theme();
      },
      label: "clear goal",
      get mono() {
        return mono();
      },
      get onPress() {
        return props.onClear;
      }
    }), _el$21);
    _$setProp4(_el$21, "flexGrow", 1);
    _$insert4(_el$20, _$createComponent3(HudButton, {
      get theme() {
        return theme();
      },
      label: "esc",
      get mono() {
        return mono();
      },
      flushRight: true,
      get onPress() {
        return props.onClose;
      }
    }), null);
    _$insert4(_el$9, _$createComponent3(Show3, {
      get when() {
        return props.contextOpen;
      },
      get children() {
        var _el$22 = _$createElement4("box");
        _$setProp4(_el$22, "flexDirection", "column");
        _$setProp4(_el$22, "marginTop", 0);
        _$insert4(_el$22, () => (props.menuRows ?? (() => contextMenuRows({
          hasReason: Boolean(g().reason && props.onCopyReason),
          hasSummary: Boolean(latestSummary() && props.onCopySummary),
          hasDossier: Boolean(props.onCopyDossier && props.onSaveDossier)
        })))().map((row, index) => {
          const gutter = index === 0 ? "menu" : "";
          const selected = () => (props.menuSelected?.() ?? 0) === index;
          switch (row.id) {
            case CONTEXT_MENU_COPY_CONDITION:
              return _$createComponent3(HudMenuRow, {
                get theme() {
                  return theme();
                },
                get mono() {
                  return mono();
                },
                gutter,
                get text() {
                  return row.text;
                },
                get enabled() {
                  return row.enabled;
                },
                get selected() {
                  return selected();
                },
                get onPress() {
                  return menuAction(copyCondition);
                }
              });
            case CONTEXT_MENU_COPY_REASON:
              return _$createComponent3(HudMenuRow, {
                get theme() {
                  return theme();
                },
                get mono() {
                  return mono();
                },
                gutter,
                get text() {
                  return row.text;
                },
                get enabled() {
                  return row.enabled;
                },
                get selected() {
                  return selected();
                },
                get onPress() {
                  return menuAction(() => {
                    const r = g().reason;
                    if (r)
                      props.onCopyReason?.(r);
                  });
                }
              });
            case CONTEXT_MENU_COPY_SUMMARY:
              return _$createComponent3(HudMenuRow, {
                get theme() {
                  return theme();
                },
                get mono() {
                  return mono();
                },
                gutter,
                get text() {
                  return row.text;
                },
                get enabled() {
                  return row.enabled;
                },
                get selected() {
                  return selected();
                },
                get onPress() {
                  return menuAction(() => {
                    const s = latestSummary();
                    if (s)
                      props.onCopySummary?.(s);
                  });
                }
              });
            case CONTEXT_MENU_COPY_DOSSIER:
              return _$createComponent3(HudMenuRow, {
                get theme() {
                  return theme();
                },
                get mono() {
                  return mono();
                },
                gutter,
                get text() {
                  return row.text;
                },
                get enabled() {
                  return row.enabled;
                },
                get selected() {
                  return selected();
                },
                get onPress() {
                  return menuAction(() => props.onCopyDossier?.());
                }
              });
            case CONTEXT_MENU_SAVE_DOSSIER:
              return _$createComponent3(HudMenuRow, {
                get theme() {
                  return theme();
                },
                get mono() {
                  return mono();
                },
                gutter,
                get text() {
                  return row.text;
                },
                get enabled() {
                  return row.enabled;
                },
                get selected() {
                  return selected();
                },
                get onPress() {
                  return menuAction(() => props.onSaveDossier?.());
                }
              });
            case CONTEXT_MENU_CLEAR:
              return _$createComponent3(HudMenuRow, {
                get theme() {
                  return theme();
                },
                get mono() {
                  return mono();
                },
                gutter,
                get text() {
                  return row.text;
                },
                get danger() {
                  return row.danger;
                },
                get enabled() {
                  return row.enabled;
                },
                get selected() {
                  return selected();
                },
                get onPress() {
                  return menuAction(() => props.onClear());
                }
              });
          }
        }));
        return _el$22;
      }
    }), null);
    _$effect4((_p$) => {
      var _v$0 = width(), _v$1 = borderColor(), _v$10 = theme().background?.raised?.high, _v$11 = stateColor(), _v$12 = TextAttributes4.BOLD, _v$13 = theme().text.faint, _v$14 = theme().text.base, _v$15 = theme().text.faint, _v$16 = stateColor(), _v$17 = TextAttributes4.BOLD, _v$18 = theme().text.muted;
      _v$0 !== _p$.e && (_p$.e = _$setProp4(_el$9, "width", _v$0, _p$.e));
      _v$1 !== _p$.t && (_p$.t = _$setProp4(_el$9, "borderColor", _v$1, _p$.t));
      _v$10 !== _p$.a && (_p$.a = _$setProp4(_el$9, "backgroundColor", _v$10, _p$.a));
      _v$11 !== _p$.o && (_p$.o = _$setProp4(_el$1, "fg", _v$11, _p$.o));
      _v$12 !== _p$.i && (_p$.i = _$setProp4(_el$1, "attributes", _v$12, _p$.i));
      _v$13 !== _p$.n && (_p$.n = _$setProp4(_el$11, "fg", _v$13, _p$.n));
      _v$14 !== _p$.s && (_p$.s = _$setProp4(_el$13, "fg", _v$14, _p$.s));
      _v$15 !== _p$.h && (_p$.h = _$setProp4(_el$15, "fg", _v$15, _p$.h));
      _v$16 !== _p$.r && (_p$.r = _$setProp4(_el$17, "fg", _v$16, _p$.r));
      _v$17 !== _p$.d && (_p$.d = _$setProp4(_el$17, "attributes", _v$17, _p$.d));
      _v$18 !== _p$.l && (_p$.l = _$setProp4(_el$18, "fg", _v$18, _p$.l));
      return _p$;
    }, {
      e: undefined,
      t: undefined,
      a: undefined,
      o: undefined,
      i: undefined,
      n: undefined,
      s: undefined,
      h: undefined,
      r: undefined,
      d: undefined,
      l: undefined
    });
    return _el$9;
  })();
};

// src/core/scrollbar.ts
var scrollbarTrackOptions = (theme, mono) => {
  const raised = theme.background?.raised?.high;
  const thumb = mono ? theme.text.base : theme.text.muted;
  return raised === undefined ? { foregroundColor: thumb } : { backgroundColor: raised, foregroundColor: thumb };
};

// src/core/entries.ts
var stripVolatile = (key, value) => key === "elapsedMs" ? undefined : value;
var CHEAP_KEYS = [
  "version",
  "id",
  "sessionID",
  "directory",
  "condition",
  "status",
  "setAt",
  "startedAt",
  "turns",
  "stall",
  "retries",
  "checkins",
  "evaluating",
  "waiting",
  "queued"
];
var goalsEqual = (a, b) => {
  if (a === b)
    return true;
  if (!a || !b)
    return false;
  for (const key of CHEAP_KEYS) {
    if (a[key] !== b[key])
      return false;
  }
  if (a.history.length !== b.history.length)
    return false;
  return JSON.stringify(a, stripVolatile) === JSON.stringify(b, stripVolatile);
};
var ENTRY_CAP = 64;
function pruneSnapshotEntries(entries, keep, cap = ENTRY_CAP) {
  const keys = Object.keys(entries);
  if (keys.length <= cap)
    return entries;
  let changed = false;
  const out = {};
  for (const [sessionID, entry] of Object.entries(entries)) {
    out[sessionID] = entry;
  }
  const rank = (k) => {
    const g = out[k].goal;
    return g !== null && isLive(g.status) ? 1 : 0;
  };
  const sorted = keys.slice().sort((a, b) => rank(a) - rank(b) || out[a].receivedAt - out[b].receivedAt);
  let overflow = keys.length - cap;
  for (const k of sorted) {
    if (overflow <= 0)
      break;
    if (k === keep || rank(k) === 1)
      continue;
    delete out[k];
    overflow--;
    changed = true;
  }
  return changed ? out : entries;
}
var shouldKeepPlanningPlaceholder = (previous, next, sessionID, fromPull) => isPlanningSnapshot(previous, sessionID) && fromPull && (next === null || !isLive(next.status));
var PLANNING_PULL_GRACE_MS = 35000;
var isStalePlanningPull = (planningAt, next, nowMs, graceMs = PLANNING_PULL_GRACE_MS) => planningAt !== undefined && nowMs - planningAt >= 0 && nowMs - planningAt < graceMs && (next === null || !isLive(next.status) || next.setAt < planningAt);
function dropSessions(entries, ids, keep) {
  if (ids.length === 0)
    return entries;
  const drop = new Set(ids);
  const out = {};
  let removed = false;
  for (const [sessionID, entry] of Object.entries(entries)) {
    if (drop.has(sessionID) && sessionID !== keep) {
      removed = true;
      continue;
    }
    out[sessionID] = entry;
  }
  return removed ? out : entries;
}
function terminalStampOf(existing, goal, now) {
  if (goal !== null && !isLive(goal.status))
    return existing?.terminalAt ?? now;
  return;
}
function bumpReceivedAt(entries, sessionID, now) {
  const existing = entries[sessionID];
  if (!existing)
    return entries;
  return { ...entries, [sessionID]: { ...existing, receivedAt: now } };
}
function preserveCarriedFields(previous, next) {
  if (next === null)
    return next;
  const sameRecord = previous !== null && previous !== undefined && previous.id === next.id ? previous : undefined;
  const landed = compactionJustLanded(sameRecord, next);
  let merged = next;
  if (merged.contextSize === undefined && !landed) {
    const carried = sameRecord?.contextSize;
    if (typeof carried === "number" && Number.isFinite(carried) && carried >= 0)
      merged = { ...merged, contextSize: carried };
  }
  if (merged.spend === undefined) {
    const carried = sameRecord?.spend;
    if (carried)
      merged = { ...merged, spend: carried };
  }
  return merged;
}
function compactionJustLanded(previous, next) {
  const landed = next.loopCompact?.landedAt;
  if (landed === undefined)
    return false;
  return previous?.loopCompact?.landedAt !== landed;
}
var applySnapshot = (entries, sessionID, goal, nowMs, keep, cap = ENTRY_CAP) => {
  const existing = entries[sessionID];
  if (existing && goalsEqual(existing.goal, goal))
    return pruneSnapshotEntries(bumpReceivedAt(entries, sessionID, nowMs), keep, cap);
  const next = { ...entries, [sessionID]: { goal, receivedAt: nowMs, terminalAt: terminalStampOf(existing, goal, nowMs) } };
  return pruneSnapshotEntries(next, keep, cap);
};

// src/core/wire.ts
var sameDirectory = (a, b) => {
  const norm = (p) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "");
  const left = norm(a);
  const right = norm(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
};
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isString = (value) => typeof value === "string";
var isBoolean = (value) => typeof value === "boolean";
var isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
var GOAL_STATUSES = new Set(["active", "paused", "achieved", "impossible", "cleared", "failed"]);
var PAUSE_CAUSES = new Set(["cap", "stall", "user", "repeated_failure", "usage_limit"]);
var isPauseCause = (value) => isString(value) && PAUSE_CAUSES.has(value);
var isGoalStatus = (value) => isString(value) && GOAL_STATUSES.has(value);
var VERDICTS = new Set(["met", "not_met", "impossible"]);
var isVerdict = (value) => isString(value) && VERDICTS.has(value);
var NOTICE_KINDS = new Set([
  "set",
  "status",
  "cleared",
  "achieved",
  "impossible",
  "paused",
  "resumed",
  "retry",
  "failed",
  "checkin",
  "error",
  "compact",
  "loop"
]);
var isNoticeKind = (value) => isString(value) && NOTICE_KINDS.has(value);
var NOTICE_LEVELS = new Set(["info", "success", "warning", "error"]);
var isNoticeLevel = (value) => isString(value) && NOTICE_LEVELS.has(value);
var isUsageSnapshot = (value) => isRecord(value) && isFiniteNumber(value.cost) && isFiniteNumber(value.input) && isFiniteNumber(value.output) && isFiniteNumber(value.reasoning) && isFiniteNumber(value.cacheRead) && isFiniteNumber(value.cacheWrite);
var VERIFY_EXECUTION_MODES = new Set(["command", "artifact", "reused-command", "reused-artifact", "skipped"]);
var isStringArray = (value) => Array.isArray(value) && value.every(isString);
var isVerifyCheckType = (value) => isString(value) && VERIFY_CHECK_TYPES.has(value);
var isVerifyCheckEvidence = (value) => isRecord(value) && isString(value.id) && isVerifyCheckType(value.type) && isString(value.command) && isBoolean(value.required) && isBoolean(value.scoped) && isBoolean(value.pass) && (value.code === null || isFiniteNumber(value.code)) && (value.label === undefined || isString(value.label)) && (value.timedOut === undefined || isBoolean(value.timedOut)) && (value.tail === undefined || isString(value.tail)) && (value.reason === undefined || isString(value.reason)) && (value.source === undefined || isString(value.source) && VERIFY_CHECK_SOURCES.has(value.source)) && (value.evidenceMode === undefined || isString(value.evidenceMode) && VERIFY_EVIDENCE_MODES.has(value.evidenceMode)) && (value.runState === undefined || isString(value.runState) && VERIFY_RUN_STATES.has(value.runState)) && (value.scopeDecision === undefined || isString(value.scopeDecision)) && (value.nextAction === undefined || isString(value.nextAction)) && (value.durationMs === undefined || isFiniteNumber(value.durationMs)) && (value.reused === undefined || isBoolean(value.reused)) && (value.reusedFrom === undefined || isString(value.reusedFrom)) && (value.parallel === undefined || isBoolean(value.parallel)) && (value.concurrency === undefined || isFiniteNumber(value.concurrency)) && (value.skipped === undefined || isBoolean(value.skipped)) && (value.artifactPatterns === undefined || isStringArray(value.artifactPatterns)) && (value.artifactMatched === undefined || isStringArray(value.artifactMatched)) && (value.artifactMissing === undefined || isStringArray(value.artifactMissing)) && (value.executionMode === undefined || isString(value.executionMode) && VERIFY_EXECUTION_MODES.has(value.executionMode));
var isVerifyTiming = (value) => isRecord(value) && isFiniteNumber(value.totalMs) && isFiniteNumber(value.concurrency) && isBoolean(value.parallel) && isFiniteNumber(value.reused) && isFiniteNumber(value.executed) && isFiniteNumber(value.skipped);
var isMalformedGoalCheck = (value) => isRecord(value) && isString(value.raw) && isString(value.reason);
var isVerdictVerificationMatrix = (value) => isRecord(value) && isString(value.profile) && isBoolean(value.broadGoal) && isBoolean(value.pass) && Array.isArray(value.checks) && value.checks.every(isVerifyCheckEvidence) && Array.isArray(value.missing) && value.missing.every(isString) && (value.coverageReasons === undefined || isStringArray(value.coverageReasons)) && (value.timing === undefined || isVerifyTiming(value.timing)) && (value.malformedGoalChecks === undefined || Array.isArray(value.malformedGoalChecks) && value.malformedGoalChecks.every(isMalformedGoalCheck));
var isLastVerification = (value) => isVerdictVerificationMatrix(value) && isFiniteNumber(value.at);
var PENDING_EVALUATION_PHASES = new Set(["evaluate", "continue"]);
var isPendingEvaluation = (value) => isRecord(value) && isFiniteNumber(value.turn) && isFiniteNumber(value.tools) && isString(value.condition) && isString(value.phase) && PENDING_EVALUATION_PHASES.has(value.phase) && isFiniteNumber(value.at);
var isVerdictEntry = (value) => isRecord(value) && isFiniteNumber(value.turn) && isVerdict(value.verdict) && isString(value.reason) && isFiniteNumber(value.at) && (value.toolCalls === undefined || isFiniteNumber(value.toolCalls)) && (value.spend === undefined || isUsageSnapshot(value.spend)) && (value.sha === undefined || isString(value.sha)) && (value.verify === undefined || isVerdictVerify(value.verify)) && (value.verification === undefined || isVerdictVerificationMatrix(value.verification));
var isLoopEntry = (value) => isRecord(value) && isFiniteNumber(value.version) && isString(value.condition) && isString(value.summary) && isString(value.reason) && isFiniteNumber(value.turns) && isFiniteNumber(value.toolCalls) && isFiniteNumber(value.endedAt) && (value.contextTokens === undefined || isFiniteNumber(value.contextTokens)) && (value.sha === undefined || typeof value.sha === "string") && (value.spend === undefined || isUsageSnapshot(value.spend));
var isLoopCompact = (value) => isRecord(value) && isFiniteNumber(value.requestedAt) && isFiniteNumber(value.iteration) && isFiniteNumber(value.misses) && (value.estimatedTokens === undefined || isFiniteNumber(value.estimatedTokens)) && (value.landedAt === undefined || isFiniteNumber(value.landedAt)) && (value.unmeasurableTicks === undefined || isFiniteNumber(value.unmeasurableTicks)) && (value.stalenessUnknown === undefined || isBoolean(value.stalenessUnknown)) && (value.unwillingWarned === undefined || isBoolean(value.unwillingWarned));
var isLastVerify = (value) => isRecord(value) && isString(value.command) && (value.code === null || isFiniteNumber(value.code)) && isFiniteNumber(value.at) && (value.timedOut === undefined || isBoolean(value.timedOut)) && (value.tail === undefined || isString(value.tail));
var isVerdictVerify = (value) => isRecord(value) && isString(value.command) && (value.code === null || isFiniteNumber(value.code)) && (value.timedOut === undefined || isBoolean(value.timedOut)) && (value.tail === undefined || isString(value.tail));
var isGoalSnapshot = (value) => {
  if (!isRecord(value))
    return false;
  if (value.version !== 1)
    return false;
  if (!isString(value.id) || value.id === "" || !isString(value.sessionID) || value.sessionID === "" || !isString(value.directory) || !isString(value.condition))
    return false;
  if (!isGoalStatus(value.status))
    return false;
  if (value.reason !== undefined && !isString(value.reason))
    return false;
  if (value.pauseCause !== undefined && !isPauseCause(value.pauseCause))
    return false;
  if (value.failureLabel !== undefined && !isString(value.failureLabel))
    return false;
  if (value.verdict !== undefined && !isVerdict(value.verdict))
    return false;
  if (!isFiniteNumber(value.setAt) || !isFiniteNumber(value.startedAt))
    return false;
  if (value.endedAt !== undefined && !isFiniteNumber(value.endedAt))
    return false;
  if (!isFiniteNumber(value.turns) || !isFiniteNumber(value.stall) || !isFiniteNumber(value.retries) || !isFiniteNumber(value.checkins))
    return false;
  if (!isUsageSnapshot(value.baseline))
    return false;
  if (value.final !== undefined && !isUsageSnapshot(value.final))
    return false;
  if (!Array.isArray(value.history) || !value.history.every(isVerdictEntry))
    return false;
  if (!isFiniteNumber(value.elapsedMs) || !isBoolean(value.evaluating) || !isBoolean(value.waiting))
    return false;
  if (value.queued !== undefined && !isBoolean(value.queued))
    return false;
  if (value.spend !== undefined && !isUsageSnapshot(value.spend))
    return false;
  if (value.contextSize !== undefined && !isFiniteNumber(value.contextSize))
    return false;
  if (value.compactAtTokens !== undefined && !isFiniteNumber(value.compactAtTokens))
    return false;
  if (value.loopEnabled !== undefined && !isBoolean(value.loopEnabled))
    return false;
  if (value.loopIteration !== undefined && !isFiniteNumber(value.loopIteration))
    return false;
  if (value.loopObjective !== undefined && !isString(value.loopObjective))
    return false;
  if (value.loopMaxLoops !== undefined && !isFiniteNumber(value.loopMaxLoops))
    return false;
  if (value.loopNotProgress !== undefined && !isFiniteNumber(value.loopNotProgress))
    return false;
  if (value.historyDropped !== undefined && (!isFiniteNumber(value.historyDropped) || value.historyDropped < 0))
    return false;
  if (value.loopHistory !== undefined && (!Array.isArray(value.loopHistory) || !value.loopHistory.every(isLoopEntry)))
    return false;
  if (value.loopHistoryDropped !== undefined && (!isFiniteNumber(value.loopHistoryDropped) || value.loopHistoryDropped < 0))
    return false;
  if (value.completedConditions !== undefined && (!Array.isArray(value.completedConditions) || !value.completedConditions.every(isString)))
    return false;
  if (value.completedConditionsDropped !== undefined && (!isFiniteNumber(value.completedConditionsDropped) || value.completedConditionsDropped < 0))
    return false;
  if (value.loopCompact !== undefined && !isLoopCompact(value.loopCompact))
    return false;
  if (value.reanchorCount !== undefined && (!isFiniteNumber(value.reanchorCount) || value.reanchorCount < 0))
    return false;
  if (value.lastVerify !== undefined && !isLastVerify(value.lastVerify))
    return false;
  if (value.lastVerification !== undefined && !isLastVerification(value.lastVerification))
    return false;
  if (value.waitingSince !== undefined && !isFiniteNumber(value.waitingSince))
    return false;
  if (value.waitingSubagents !== undefined && !isFiniteNumber(value.waitingSubagents))
    return false;
  if (value.pendingEvaluation !== undefined && !isPendingEvaluation(value.pendingEvaluation))
    return false;
  return true;
};
var parseGoalSnapshot = (value) => isGoalSnapshot(value) ? value : undefined;
var parseListGoalOutput = (value) => {
  if (!isRecord(value) || !Array.isArray(value.goals))
    return;
  const out = [];
  for (const entry of value.goals) {
    const parsed = parseGoalSnapshot(entry);
    if (parsed)
      out.push(parsed);
  }
  return out;
};
var parseGetGoalOutput = (value) => {
  if (!isRecord(value))
    return;
  const goal = value.goal;
  if (goal === null)
    return { goal: null };
  const parsed = parseGoalSnapshot(goal);
  return parsed ? { goal: parsed } : undefined;
};
var parseChangedEvent = (value) => {
  if (!isRecord(value))
    return;
  const sessionID = value.sessionID;
  if (!isString(sessionID) || sessionID === "")
    return;
  const goal = value.goal;
  if (goal === undefined)
    return;
  if (goal === null)
    return { sessionID, goal: null };
  const parsed = parseGoalSnapshot(goal);
  return parsed ? { sessionID, goal: parsed } : undefined;
};
var parseNotice = (value) => {
  if (!isRecord(value))
    return;
  const { sessionID, kind, level, title, message } = value;
  if (!isString(sessionID) || sessionID === "")
    return;
  if (!isNoticeKind(kind) || !isNoticeLevel(level))
    return;
  if (!isString(title) || !isString(message))
    return;
  return { sessionID, kind, level, title, message };
};

// src/core/repull.ts
var makeGoalRefresh = (deps) => async (sessionID) => {
  const output = parseGetGoalOutput(await deps.get(sessionID));
  if (!output)
    return false;
  deps.put(sessionID, output.goal);
  return true;
};

// src/core/abort-sleep.ts
var abortableSleep = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) {
    resolve();
    return;
  }
  const onAbort = () => {
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  signal.addEventListener("abort", onAbort, { once: true });
});

// src/core/rpc-pump.ts
var RPC_RESUBSCRIBE_DELAY_MS = 1000;
var pumpRpcEvent = async (options) => {
  const { name, signal, subscribe, handle, catchUp, log } = options;
  const sleep = options.sleep ?? abortableSleep;
  while (!signal.aborted) {
    try {
      for await (const event of subscribe()) {
        if (signal.aborted)
          return;
        try {
          handle(event);
        } catch (error) {
          log?.("rpc event handler failed", { name, error: errorMessage(error) });
        }
      }
      log?.("rpc event stream ended", { name });
    } catch (error) {
      log?.("rpc event stream dropped", { name, error: errorMessage(error) });
    }
    if (signal.aborted)
      return;
    try {
      catchUp?.();
    } catch (error) {
      log?.("rpc catch-up failed", { name, error: errorMessage(error) });
    }
    await sleep(RPC_RESUBSCRIBE_DELAY_MS, signal);
  }
};

// src/core/mirror.ts
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync as writeFileSync2 } from "fs";
import { tmpdir } from "os";
import { join as join2 } from "path";
var fileFor = (dir, sessionID) => {
  const safe = sessionID.replace(/[^a-zA-Z0-9_-]/g, "_");
  return join2(dir, `${safe}.json`);
};
var createGoalMirror = (dir = join2(tmpdir(), "goal-loop-mirror")) => {
  const ensured = new Set;
  const write = (snapshot) => {
    const target = fileFor(dir, snapshot.sessionID);
    const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    const body = JSON.stringify(snapshot);
    const writeOnce = () => {
      if (!ensured.has(dir)) {
        mkdirSync(dir, { recursive: true, mode: 448 });
        ensured.add(dir);
      }
      writeFileSync2(tmp, body, { mode: 384 });
      renameSync(tmp, target);
    };
    try {
      writeOnce();
    } catch (error) {
      if (ensured.has(dir) && error?.code === "ENOENT") {
        try {
          ensured.delete(dir);
          writeOnce();
        } catch (error) {
          console.warn("goal mirror write retry failed", { error: String(error) });
        }
        return;
      }
      console.warn("goal mirror write failed", { error: String(error) });
    }
  };
  const remove = (sessionID) => {
    try {
      rmSync(fileFor(dir, sessionID), { force: true });
    } catch {}
  };
  const read = (sessionID, directory) => {
    try {
      const raw = readFileSync(fileFor(dir, sessionID), "utf8");
      const parsed = parseGoalSnapshot(JSON.parse(raw));
      if (!parsed)
        return;
      if (parsed.sessionID !== sessionID)
        return;
      if (directory && !sameDirectory(parsed.directory, directory))
        return;
      return parsed;
    } catch {
      return;
    }
  };
  return { write, remove, read };
};

// src/tui-actions.ts
import { readFileSync as readFileSync2, readdirSync as readdirSync2, statSync } from "fs";
import { join as join4 } from "path";

// src/core/dossier-review.ts
import { resolve as resolve3 } from "path";
var reviewName = (nowMs, attempt = 0) => artifactName("dossier-review", nowMs, attempt);
var { verifyCell: verifyCell3, reachCell: reachCell2, signCell: signCell2 } = recordCellHelpers();
var reviewVerdict = (exists, onThisLine, underSeal) => {
  if (exists === "no" || onThisLine === "no" || underSeal === "no")
    return "gaps";
  if (exists === "yes" && onThisLine === "yes" && underSeal === "yes")
    return "clean";
  return "unknown";
};
function buildReview(goal, directory, nowMs, probes = {}) {
  const verifyProbe = probes.verify ?? gitCatFileProbe(directory);
  const reachProbe = probes.reach ?? gitAncestorProbe(directory);
  const signProbe = probes.sign ?? gitSignProbe(directory);
  const verification = verifyRecord(goal, verifyProbe);
  const reach = reachRecord(goal, reachProbe);
  const sign = signRecord(goal, signProbe);
  const base = buildLoopDossier(goal, nowMs);
  const stamp = stampOf(nowMs);
  const reachBySha = new Map(reach.checks.map((check) => [check.sha, check.status]));
  const signBySha = new Map(sign.checks.map((check) => [check.sha, check.status]));
  const rows = verification.checks.map((check) => {
    const exists = verifyCell3(check.status);
    const onThisLine = reachCell2(reachBySha.get(check.sha) ?? "unknown");
    const underSeal = signCell2(signBySha.get(check.sha) ?? "unknown");
    return {
      sha: check.sha,
      shortSha: shortSha(check.sha),
      iterations: check.iterations,
      exists,
      onThisLine,
      underSeal,
      verdict: reviewVerdict(exists, onThisLine, underSeal)
    };
  });
  const clean = rows.filter((row) => row.verdict === "clean").length;
  const gaps = rows.filter((row) => row.verdict === "gaps").length;
  const unknown = rows.filter((row) => row.verdict === "unknown").length;
  const appendix = [
    "## Review (freshly probed at generation time)",
    "",
    `_The bookkeeping above is the record's own and was not re-verified; it renders what the record holds, nothing more. The shas the record quotes were re-probed here, fresh, against \`${directory}\`, at ${stamp}: existence (the object store), ancestry (this line), and the seal (git's signature check). A verdict of \`clean\` requires a yes on all three; any \`no\` makes the row \`gaps\`; a row with no \`no\` but at least one question git could not answer is \`unknown\` \u2014 never collapsed into either. Existence is not ancestry, ancestry is not the seal; no question substitutes for another._`,
    ""
  ];
  if (verification.unique === 0) {
    appendix.push("The record quotes no sha \u2014 there is nothing to review. An unshaded record cannot be re-probed, and none is claimed.", "");
  } else {
    appendix.push("| sha | quoted at | exists | on this line | under seal | verdict |", "| --- | --- | --- | --- | --- | --- |");
    for (const row of rows) {
      appendix.push(`| ${row.shortSha} | ${iterationList(row.iterations)} | ${row.exists} | ${row.onThisLine} | ${row.underSeal} | ${row.verdict} |`);
    }
    appendix.push("", `- Existence: ${verification.present} of ${verification.unique} shas resolve (${verification.unknown} unknown \u2014 never counted as present)`, `- Ancestry: ${reach.ancestors} of ${reach.unique} shas on this line (${reach.unknown} unknown)`, `- Seal: ${sign.verified} of ${sign.unique} shas under seal (${sign.unverified} not under seal \u2014 not an accusation; ${sign.unknown} unknown)`, `- All three: ${clean} of ${verification.unique} shas clean (present \xB7 on this line \xB7 under seal) \xB7 ${gaps} with gaps \xB7 ${unknown} unverifiable`, "", "A clean row is the strongest thing this review can say: the object resolves, it belongs to this line, and git verified a signature on it at generation time. Anything short of that is not an accusation \u2014 existence is not ancestry, ancestry is not the seal, and most commits are unsigned. This file is a snapshot of the record's receipts at the moment it was written, and the stamp above travels with it. For a re-check weeks later, `goal.dossier.attest` answers whether what a sealed copy attests still holds.", "");
  }
  const markdown = `${base}

${appendix.join(`
`)}`;
  return { markdown, verification, reach, sign, unique: verification.unique, clean, gaps, unknown };
}
function exportReview(goal, nowMs, dir, probes = {}) {
  const targetDir = resolve3(dir);
  const review = buildReview(goal, targetDir, nowMs, probes);
  const bytes = Buffer.byteLength(review.markdown, "utf8");
  const { path, attempts } = uniquePath(targetDir, (attempt) => reviewName(nowMs, attempt), review.markdown, "review", MAX_EXPORT_ATTEMPTS);
  return {
    path,
    bytes,
    attempts,
    unique: review.unique,
    clean: review.clean,
    gaps: review.gaps,
    unknown: review.unknown,
    verification: review.verification,
    reach: review.reach,
    sign: review.sign
  };
}
function reviewSummaryLine(review) {
  if (review.unique === 0)
    return "record quotes no shas to review";
  if (review.gaps > 0)
    return `review written with gaps: ${review.clean} of ${review.unique} shas clean on all three questions`;
  if (review.unknown > 0)
    return `review unverifiable: ${review.clean} of ${review.unique} shas clean, ${review.unknown} could not answer`;
  return `review written: ${review.clean} of ${review.unique} shas clean on all three questions`;
}

// src/core/spend-ledger.ts
import { resolve as resolve4 } from "path";
var spendLedgerName = (nowMs, attempt = 0) => artifactName("spend-ledger", nowMs, attempt);
var measuredSpend = (entry) => {
  const spend = entry.spend;
  if (!spend)
    return;
  const fields = [spend.cost, spend.input, spend.output, spend.reasoning, spend.cacheRead, spend.cacheWrite];
  if (!fields.every((n) => Number.isFinite(n) && n >= 0))
    return;
  return spend;
};
var count = (n) => n !== undefined && Number.isFinite(n) ? String(Math.round(n)) : GAP;
var costCell = (spend) => spend ? formatCost(spend.cost) : GAP;
var toolsCell = (entry) => Number.isFinite(entry.toolCalls) ? String(entry.toolCalls) : GAP;
var totalsOf = (entries) => {
  let measured = 0;
  let turns = 0;
  let tools = 0;
  let cost = 0;
  let input = 0;
  let output = 0;
  let reasoning = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  for (const entry of entries) {
    turns += Number.isFinite(entry.turns) ? entry.turns : 0;
    tools += Number.isFinite(entry.toolCalls) ? entry.toolCalls : 0;
    const spend = measuredSpend(entry);
    if (!spend)
      continue;
    measured += 1;
    cost += spend.cost;
    input += spend.input;
    output += spend.output;
    reasoning += spend.reasoning;
    cacheRead += spend.cacheRead;
    cacheWrite += spend.cacheWrite;
  }
  if (measured === 0)
    return { iterations: entries.length, measured, turns, tools };
  return { iterations: entries.length, measured, turns, tools, cost, input, output, reasoning, cacheRead, cacheWrite };
};
function buildSpendLedger(goal, nowMs) {
  const entries = goal.loopHistory ?? [];
  const dropped = goal.loopHistoryDropped ?? 0;
  const isLoop = Boolean(goal.loopEnabled);
  const totals = totalsOf(entries);
  const stamp = isoOf(nowMs);
  const lines = [];
  lines.push(isLoop ? "# Goal loop spend ledger" : "# Goal spend ledger");
  lines.push("");
  lines.push(`_Generated ${stamp} from the goal-loop plugin's record. Every figure below is the record's own measurement \u2014 the usage delta the harness attributed to each landed iteration (arm \u2192 advance). A measurement the record does not carry renders as ${GAP}, never estimated. The session id is omitted on purpose._`);
  lines.push("");
  lines.push(isLoop ? "## Objective" : "## Condition");
  lines.push("");
  lines.push(...quote(isLoop ? goal.loopObjective ?? goal.condition : goal.condition));
  lines.push("");
  lines.push(dropped > 0 ? `## Per-iteration spend (${entries.length} most recent of ${entries.length + dropped} landed iterations)` : `## Per-iteration spend (${entries.length} landed iteration${entries.length === 1 ? "" : "s"})`);
  if (dropped > 0)
    lines.push(`_${dropped} earlier iteration record${dropped === 1 ? "" : "s"} dropped by the loop-history retention cap (${MAX_LOOP_HISTORY_ENTRIES} kept); the rows and totals below cover the retained iterations only \u2014 the dropped ones are not $0.00, they are unknown._`);
  lines.push("");
  if (entries.length === 0) {
    lines.push("None \u2014 this record has not landed an iteration, so there is nothing to attribute. No figures are claimed.");
    lines.push("");
  } else {
    lines.push("| iteration | ended | spend | in | out | reasoning | cache read | cache write | tools | sha |", "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
    for (const entry of entries) {
      const spend = measuredSpend(entry);
      lines.push(`| v${entry.version} | ${isoOf(entry.endedAt)} | ${costCell(spend)} | ${count(spend?.input)} | ${count(spend?.output)} | ${count(spend?.reasoning)} | ${count(spend?.cacheRead)} | ${count(spend?.cacheWrite)} | ${toolsCell(entry)} | ${shortSha(entry.sha)} |`);
    }
    lines.push("");
  }
  lines.push("## Totals");
  lines.push("");
  lines.push(`- Iterations recorded: ${totals.iterations}${dropped > 0 ? ` (+ ${dropped} dropped by the retention cap; totals cover the retained iterations only)` : ""}`);
  lines.push(`- Turns: ${totals.turns} \xB7 Tool calls: ${totals.tools}`);
  if (totals.measured === 0) {
    lines.push("- Spend across iterations: no iteration carried a measurement");
    lines.push(`- In tokens: ${GAP} \xB7 Out tokens: ${GAP} \xB7 Reasoning tokens: ${GAP}`);
    lines.push(`- Cache read: ${GAP} \xB7 Cache write: ${GAP}`);
  } else {
    const partial = totals.measured < totals.iterations ? ` (${totals.measured} of ${totals.iterations} iterations measured \u2014 the unmeasured iterations are not $0.00; they are unknown)` : "";
    lines.push(`- Spend across measured iterations: ${formatCost(totals.cost ?? 0)}${partial}`);
    lines.push(`- In tokens: ${count(totals.input)} \xB7 Out tokens: ${count(totals.output)} \xB7 Reasoning tokens: ${count(totals.reasoning)}`);
    lines.push(`- Cache read: ${count(totals.cacheRead)} \xB7 Cache write: ${count(totals.cacheWrite)}`);
    if (totals.measured < totals.iterations) {
      lines.push(`- Token totals sum the ${totals.measured} measured iterations only; adding the ${totals.iterations - totals.measured} unmeasured ones would be inventing numbers.`);
    }
  }
  lines.push("");
  lines.push("---");
  lines.push("_goal-loop spend ledger \xB7 source: plugin record \xB7 the figures are the record's own measurements; cost is the host's reported usage delta, not a re-price; nothing was estimated, sampled, probed, or re-verified; an iteration counts as measured only when its full usage snapshot is present and finite; a measurement the record does not carry renders as " + GAP + "._");
  return {
    markdown: lines.join(`
`),
    iterations: totals.iterations,
    measured: totals.measured,
    ...totals.cost !== undefined ? { spendTotal: totals.cost } : {}
  };
}
function exportSpendLedger(goal, nowMs, dir) {
  const targetDir = resolve4(dir);
  const ledger = buildSpendLedger(goal, nowMs);
  const bytes = Buffer.byteLength(ledger.markdown, "utf8");
  const { path, attempts } = uniquePath(targetDir, (attempt) => spendLedgerName(nowMs, attempt), ledger.markdown, "spend ledger", MAX_EXPORT_ATTEMPTS);
  return {
    path,
    bytes,
    attempts,
    iterations: ledger.iterations,
    measured: ledger.measured,
    ...ledger.spendTotal !== undefined ? { spendTotal: ledger.spendTotal } : {}
  };
}
function spendSummaryLine(result) {
  if (result.iterations === 0)
    return "no landed iterations to report";
  if (result.measured === 0)
    return `spend ledger written: no iteration carried a measurement (0 of ${result.iterations})`;
  const spend = formatCost(result.spendTotal ?? 0);
  if (result.measured < result.iterations)
    return `spend ledger written: ${spend} across ${result.measured} of ${result.iterations} measured iterations`;
  return `spend ledger written: ${spend} across ${result.iterations} iteration${result.iterations === 1 ? "" : "s"}`;
}

// src/core/dossier-index.ts
import { createHash } from "crypto";
import { closeSync, openSync, readSync, readdirSync } from "fs";
import { join as join3, resolve as resolve5 } from "path";
var dossierIndexName = (nowMs, attempt = 0) => artifactName("dossier-index", nowMs, attempt);
var STAMP = String.raw`\d{8}-\d{6}(?:-[1-9]\d*)?`;
var KIND_PATTERNS = [
  ["dossier", new RegExp(`^goal-dossier-${STAMP}\\.md$`)],
  ["review", new RegExp(`^goal-dossier-review-${STAMP}\\.md$`)],
  ["sealed", new RegExp(`^goal-dossier-sealed-${STAMP}\\.md$`)],
  ["spend ledger", new RegExp(`^goal-spend-ledger-${STAMP}\\.md$`)],
  ["index", new RegExp(`^goal-dossier-index-${STAMP}\\.md$`)]
];
var dossierArtifactKind = (name) => {
  for (const [kind, pattern] of KIND_PATTERNS) {
    if (pattern.test(name))
      return kind;
  }
  return;
};
var HASH_CHUNK_BYTES = 64 * 1024;
function hashFile(path) {
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const fd = openSync(path, "r");
  let bytes = 0;
  try {
    for (;; ) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0)
        break;
      hash.update(chunk.subarray(0, read));
      bytes += read;
    }
  } finally {
    closeSync(fd);
  }
  return { bytes, sha256: hash.digest("hex") };
}
function scanDossierArtifacts(dir) {
  const targetDir = resolve5(dir);
  const candidates = [];
  for (const item of readdirSync(targetDir, { withFileTypes: true })) {
    if (!item.isFile())
      continue;
    if (dossierArtifactKind(item.name) === undefined)
      continue;
    candidates.push(item.name);
  }
  const entries = [];
  let skipped = 0;
  for (const name of candidates) {
    const kind = dossierArtifactKind(name);
    try {
      const { bytes, sha256 } = hashFile(join3(targetDir, name));
      entries.push({ name, kind, bytes, sha256 });
    } catch {
      skipped += 1;
    }
  }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { entries, skipped };
}
function buildDossierIndex(entries, nowMs, skipped = 0) {
  if (!Number.isInteger(skipped) || skipped < 0)
    throw new Error(`skipped must be a non-negative integer, got ${formatValue(skipped)}`);
  const stamp = isoOf(nowMs);
  const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const lines = [];
  lines.push("# Goal dossier index");
  lines.push("");
  lines.push(`_Generated ${stamp}. Every row below is a file the dossier family exported into the directory this index was written from, read at generation time: file name, kind, bytes (UTF-8), sha256 of the exact bytes read. The directory path is omitted on purpose. This index inventories; it does not verify \u2014 a file can change after generation and a matching digest here proves nothing about the present._`);
  lines.push("");
  lines.push(`## Artifacts (${entries.length} file${entries.length === 1 ? "" : "s"}, ${totalBytes} bytes)`);
  lines.push("");
  if (entries.length === 0) {
    lines.push("None \u2014 the directory holds no exported dossier artifacts the dossier family recognizes. No rows are claimed.");
    lines.push("");
  } else {
    lines.push("| file | kind | bytes | sha256 |", "| --- | --- | ---: | --- |");
    for (const entry of entries) {
      lines.push(`| ${inlineCode(entry.name)} | ${entry.kind} | ${entry.bytes} | ${entry.sha256} |`);
    }
    lines.push("");
  }
  if (skipped > 0) {
    lines.push(`- ${skipped} matching file${skipped === 1 ? "" : "s"} could not be read (I/O error) and ${skipped === 1 ? "is" : "are"} not listed above; ${skipped === 1 ? "its" : "their"} bytes and digests are unknown, not zero.`);
    lines.push("");
  }
  lines.push("---");
  lines.push("_goal-loop dossier index \xB7 source: the files at generation time \xB7 sha256 computed over the exact bytes read \xB7 nothing was estimated or inferred; an unreadable file is counted, never guessed \xB7 this index inventories, it does not verify._");
  return {
    markdown: lines.join(`
`),
    artifacts: entries.length,
    bytes: totalBytes,
    skipped
  };
}
function exportDossierIndex(nowMs, dir) {
  const targetDir = resolve5(dir);
  const scan = scanDossierArtifacts(targetDir);
  const built = buildDossierIndex(scan.entries, nowMs, scan.skipped);
  const bytes = Buffer.byteLength(built.markdown, "utf8");
  const { path, attempts } = uniquePath(targetDir, (attempt) => dossierIndexName(nowMs, attempt), built.markdown, "dossier index", MAX_EXPORT_ATTEMPTS);
  return {
    path,
    bytes,
    attempts,
    artifacts: built.artifacts,
    artifactBytes: built.bytes,
    skipped: built.skipped
  };
}
function dossierIndexSummaryLine(result) {
  const skipped = result.skipped > 0 ? `; ${result.skipped} unreadable (not listed)` : "";
  if (result.artifacts === 0)
    return `dossier index written: no artifacts found${skipped}`;
  return `dossier index written: ${result.artifacts} artifact${result.artifacts === 1 ? "" : "s"}, ${result.artifactBytes} bytes${skipped}`;
}

// src/core/dossier-attest.ts
var ANSWERS = new Set(["yes", "no", "unknown"]);
var cellAnswer = (raw) => {
  const flat = raw.trim().toLowerCase();
  return ANSWERS.has(flat) ? flat : "unknown";
};
var splitRow = (line) => {
  const cells = line.split("|").map((cell) => cell.trim());
  if (cells.length >= 2 && cells[0] === "" && cells[cells.length - 1] === "")
    cells.shift(), cells.pop();
  if (cells.length < 5)
    return null;
  return cells;
};
var SHA_RE = /^[0-9a-f]{4,64}$/i;
function parseAttestationAppendix(markdown) {
  const lines = markdown.split(`
`);
  const heading = lines.findIndex((line) => line.startsWith("## Attestation"));
  if (heading === -1)
    return { kind: "unsealed" };
  const section = [];
  for (let index = heading + 1;index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("## "))
      break;
    section.push(line);
  }
  const body = section.join(`
`);
  const stamp = /at ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.Z+-]+):/.exec(body)?.[1];
  const directory = /against `([^`]+)`, at/.exec(body)?.[1];
  const gap = section.some((line) => line.includes("The record quotes no sha"));
  const rows = [];
  let malformed = 0;
  for (const line of section) {
    if (!line.startsWith("|"))
      continue;
    const cells = splitRow(line);
    if (!cells) {
      malformed += 1;
      continue;
    }
    const first = cells[0].toLowerCase();
    if (first === "sha" || /^-+$/.test(first))
      continue;
    const sha = cells[0];
    if (!SHA_RE.test(sha)) {
      malformed += 1;
      continue;
    }
    const iterations = (cells[1].match(/\d+/g) ?? []).map(Number);
    rows.push({
      sha,
      iterations,
      exists: cellAnswer(cells[2]),
      onThisLine: cellAnswer(cells[3]),
      underSeal: cellAnswer(cells[4])
    });
  }
  if (rows.length === 0 && !gap)
    return { kind: "unparsable" };
  return { kind: "sealed", stamp, directory, rows, gap, malformed };
}
var { verifyCell: verifyCell4, reachCell: reachCell3, signCell: signCell3 } = recordCellHelpers();
var shasAsGoal = (rows) => ({
  loopHistory: rows.flatMap((row, index) => row.iterations.length > 0 ? row.iterations.map((version) => ({ version, sha: row.sha })) : [{ version: index + 1, sha: row.sha }])
});
function attestSealedDossier(markdown, directory, probes = {}) {
  const parsed = parseAttestationAppendix(markdown);
  if (parsed.kind !== "sealed")
    return parsed;
  const verifyProbe = probes.verify ?? gitCatFileProbe(directory);
  const reachProbe = probes.reach ?? gitAncestorProbe(directory);
  const signProbe = probes.sign ?? gitSignProbe(directory);
  const seen = new Set;
  const uniqRows = parsed.rows.filter((row) => {
    if (seen.has(row.sha))
      return false;
    seen.add(row.sha);
    return true;
  });
  const synthetic = shasAsGoal(uniqRows);
  const verification = verifyRecord(synthetic, verifyProbe);
  const reach = reachRecord(synthetic, reachProbe);
  const sign = signRecord(synthetic, signProbe);
  const reachBySha = new Map(reach.checks.map((check) => [check.sha, check.status]));
  const signBySha = new Map(sign.checks.map((check) => [check.sha, check.status]));
  const verifyBySha = new Map(verification.checks.map((check) => [check.sha, check.status]));
  const rows = uniqRows.map((row) => {
    const now = {
      exists: verifyCell4(verifyBySha.get(row.sha) ?? "unknown"),
      onThisLine: reachCell3(reachBySha.get(row.sha) ?? "unknown"),
      underSeal: signCell3(signBySha.get(row.sha) ?? "unknown")
    };
    const seal = { exists: row.exists, onThisLine: row.onThisLine, underSeal: row.underSeal };
    const wasClean = seal.exists === "yes" && seal.onThisLine === "yes" && seal.underSeal === "yes";
    const flipped = [];
    if (wasClean) {
      if (now.exists === "no")
        flipped.push("exists");
      if (now.onThisLine === "no")
        flipped.push("on this line");
      if (now.underSeal === "no")
        flipped.push("under seal");
    }
    const nowClean = now.exists === "yes" && now.onThisLine === "yes" && now.underSeal === "yes";
    const verdict = !wasClean ? "was-not-clean" : flipped.length > 0 ? "regressed" : nowClean ? "held" : "unknown";
    return { sha: row.sha, shortSha: shortSha(row.sha), iterations: row.iterations, seal, now, verdict, flipped };
  });
  const sealedClean = rows.filter((row) => row.seal.exists === "yes" && row.seal.onThisLine === "yes" && row.seal.underSeal === "yes").length;
  const held = rows.filter((row) => row.verdict === "held").length;
  const regressed = rows.filter((row) => row.verdict === "regressed").length;
  const unknown = rows.filter((row) => row.verdict === "unknown").length;
  const wasNotClean = rows.length - sealedClean;
  return {
    kind: "attested",
    rows,
    unique: rows.length,
    sealedClean,
    held,
    regressed,
    unknown,
    wasNotClean,
    stamp: parsed.stamp,
    sealDirectory: parsed.directory,
    malformed: parsed.malformed
  };
}
function attestSummaryLine(attestation) {
  if (attestation.unique === 0)
    return "sealed dossier quotes no shas to attest";
  if (attestation.sealedClean === 0)
    return `nothing held: no sha was clean at seal time (${attestation.unique} quoted)`;
  if (attestation.regressed > 0)
    return `attestation drifted: ${attestation.regressed} of ${attestation.sealedClean} sealed-clean shas regressed since sealing`;
  if (attestation.unknown > 0)
    return `attestation unverifiable: ${attestation.held} held, ${attestation.unknown} of ${attestation.sealedClean} could not answer`;
  return `attestation holds: ${attestation.held} of ${attestation.sealedClean} sealed-clean shas still clean`;
}
function attestationReportMarkdown(result, nowMs, directory, fileName) {
  const stamp = stampOf(nowMs);
  const lines = [
    "# /loop sealed dossier attestation",
    "",
    `- Generated: ${stamp}`,
    `- Repository: ${directory}`,
    `- File re-attested: ${fileName}`,
    result.stamp !== undefined ? `- Sealed at: ${result.stamp}${result.sealDirectory !== undefined ? ` against ${result.sealDirectory}` : ""}` : "- Sealed at: unknown (the appendix does not carry a stamp this parser can read)",
    `- Shas named by the appendix: ${result.unique} unique`,
    "",
    "| sha | sealed (exists \xB7 line \xB7 seal) | now (exists \xB7 line \xB7 seal) | verdict |",
    "| --- | --- | --- | --- |"
  ];
  for (const row of result.rows) {
    const sealCell = `${row.seal.exists} \xB7 ${row.seal.onThisLine} \xB7 ${row.seal.underSeal}`;
    const nowCell = `${row.now.exists} \xB7 ${row.now.onThisLine} \xB7 ${row.now.underSeal}`;
    const verdictCell = row.verdict === "regressed" ? `regressed (${row.flipped.join(", ")})` : row.verdict;
    lines.push(`| ${row.shortSha} | ${sealCell} | ${nowCell} | ${verdictCell} |`);
  }
  if (result.rows.length === 0)
    lines.push("| \u2014 | \u2014 | \u2014 | \u2014 |");
  lines.push("", `- Held: ${result.held} \xB7 regressed: ${result.regressed} \xB7 unknown: ${result.unknown} \xB7 was not clean at seal time: ${result.wasNotClean}`, result.malformed > 0 ? `- ${result.malformed} table-looking row(s) could not be read and are excluded from every count` : "- Every table row parsed", "", "This report re-probes the shas the file names \u2014 existence in the object store, membership of this line of history, and git's signature check \u2014 against the repository at the directory named above, right now. It cannot audit the bytes around the table: an editor who rewrites appendix cells can make the file claim anything, and this report detects divergence between seal-time answers and fresh ones, not tampering with the file itself. A verdict of `regressed` means git answered yes at seal time and no right now on the named question; `unknown` means git could not answer and is counted as neither; `was-not-clean` is a sha that never qualified. Existence is not ancestry, ancestry is not the seal. The strongest thing this document can say is `held`, and it says only that three `git` processes answered yes to three questions, now.", "");
  return lines.join(`
`);
}
var SEALED_NAME_RE = /^goal-dossier-sealed-(\d{8})-(\d{6})(?:-([1-9]\d*))?\.md$/;
function sealedDossierCandidates(names, statMtimeMs) {
  const out = [];
  for (const name of names) {
    if (!SEALED_NAME_RE.test(name))
      continue;
    out.push({ name, mtimeMs: statMtimeMs(name) });
  }
  return out;
}
function selectNewestSealedDossier(entries) {
  let best;
  for (const entry of entries) {
    const match = SEALED_NAME_RE.exec(entry.name);
    if (!match)
      continue;
    const stamp = `${match[1]}-${match[2]}`;
    const attempt = match[3] !== undefined ? Number(match[3]) : 1;
    if (!best || stamp > best.stamp || stamp === best.stamp && attempt > best.attempt || stamp === best.stamp && attempt === best.attempt && entry.mtimeMs > best.mtimeMs) {
      best = { name: entry.name, stamp, attempt, mtimeMs: entry.mtimeMs };
    }
  }
  return best?.name;
}

// src/tui-actions.ts
function createDossierActions(deps) {
  const { safeToast, toastError } = deps;
  const directoryFor = (goal) => goal?.directory || deps.directory || process.cwd();
  const copyReport = (report) => {
    try {
      return deps.copyToClipboard(report);
    } catch {
      return false;
    }
  };
  const exportDossier = (sessionID, goal) => {
    if (!goal || !sessionID)
      return;
    try {
      const result = exportLoopDossier(goal, Date.now(), directoryFor(goal));
      safeToast({ title: "dossier exported", message: result.path, variant: "success", duration: TOAST_EXPORT_MS, sessionID });
    } catch (error) {
      toastError("export failed", error, sessionID);
    }
  };
  const verifyRecordAction = (sessionID, goal) => {
    if (!goal || !sessionID)
      return;
    try {
      const directory = directoryFor(goal);
      const verification = verifyRecord(goal, gitCatFileProbe(directory));
      const report = verifyReportMarkdown(goal, verification, Date.now(), directory);
      const copied = copyReport(report);
      const summary = verifySummaryLine(verification);
      const title = verification.missing > 0 ? "record does not verify" : verification.unknown > 0 ? "record unverifiable" : verification.unique === 0 ? "nothing to verify" : "record verified";
      const variant = verification.missing > 0 ? "error" : verification.unknown > 0 ? "warning" : "success";
      safeToast({ title, message: copied ? summary : `${summary} \xB7 clipboard unavailable`, variant, duration: TOAST_ACTION_MS, sessionID });
      return verification;
    } catch (error) {
      toastError("verify failed", error, sessionID);
      return;
    }
  };
  const reachRecordAction = (sessionID, goal) => {
    if (!goal || !sessionID)
      return;
    try {
      const directory = directoryFor(goal);
      const reach = reachRecord(goal, gitAncestorProbe(directory));
      const report = reachReportMarkdown(goal, reach, Date.now(), directory);
      const copied = copyReport(report);
      const summary = reachSummaryLine(reach);
      const title = reach.unreached > 0 ? "record does not reach HEAD" : reach.unknown > 0 ? "record unverifiable" : reach.unique === 0 ? "nothing to place" : "record reaches HEAD";
      const variant = reach.unreached > 0 || reach.unknown > 0 ? "warning" : "success";
      safeToast({ title, message: copied ? summary : `${summary} \xB7 clipboard unavailable`, variant, duration: TOAST_ACTION_MS, sessionID });
      return reach;
    } catch (error) {
      toastError("reach check failed", error, sessionID);
      return;
    }
  };
  const signRecordAction = (sessionID, goal) => {
    if (!goal || !sessionID)
      return;
    try {
      const directory = directoryFor(goal);
      const sign = signRecord(goal, gitSignProbe(directory));
      const report = signReportMarkdown(goal, sign, Date.now(), directory);
      const copied = copyReport(report);
      const summary = signSummaryLine(sign);
      const title = sign.unverified > 0 ? "record not under seal" : sign.unknown > 0 ? "record unverifiable" : sign.unique === 0 ? "nothing to attest" : "record under seal";
      const variant = sign.unverified > 0 || sign.unknown > 0 ? "warning" : "success";
      safeToast({ title, message: copied ? summary : `${summary} \xB7 clipboard unavailable`, variant, duration: TOAST_ACTION_MS, sessionID });
      return sign;
    } catch (error) {
      toastError("sign check failed", error, sessionID);
      return;
    }
  };
  const attestSealedDossierAction = (sessionID, goal) => {
    try {
      const directory = directoryFor(goal);
      let candidates;
      try {
        candidates = sealedDossierCandidates(readdirSync2(directory), (name) => {
          try {
            return statSync(join4(directory, name)).mtimeMs;
          } catch {
            return 0;
          }
        });
      } catch (error) {
        toastError("attest failed", error, sessionID, `cannot read ${directory}`);
        return;
      }
      const newest = selectNewestSealedDossier(candidates);
      if (!newest) {
        safeToast({ title: "no sealed dossier", message: `no goal-dossier-sealed-*.md in ${directory} \u2014 seal one first with goal.dossier.seal`, variant: "warning", duration: TOAST_ACTION_MS, sessionID });
        return;
      }
      let markdown;
      try {
        markdown = readFileSync2(join4(directory, newest), "utf8");
      } catch (error) {
        toastError("attest failed", error, sessionID, `cannot read ${newest}`);
        return;
      }
      const result = attestSealedDossier(markdown, directory);
      if (result.kind === "unsealed") {
        safeToast({ title: "not a sealed dossier", message: `${newest} carries no attestation appendix`, variant: "warning", duration: TOAST_ACTION_MS, sessionID });
        return;
      }
      if (result.kind === "unparsable") {
        safeToast({ title: "attestation unreadable", message: `${newest}: the appendix heading is present but no row parses`, variant: "warning", duration: TOAST_ACTION_MS, sessionID });
        return;
      }
      const report = attestationReportMarkdown(result, Date.now(), directory, newest);
      const copied = copyReport(report);
      const summary = attestSummaryLine(result);
      const title = result.regressed > 0 ? "attestation drifted" : result.unknown > 0 ? "attestation unverifiable" : result.unique === 0 ? "nothing to attest" : "attestation holds";
      const variant = result.regressed > 0 || result.unknown > 0 ? "warning" : "success";
      safeToast({ title, message: copied ? summary : `${summary} \xB7 clipboard unavailable`, variant, duration: TOAST_ACTION_MS, sessionID });
    } catch (error) {
      toastError("attest failed", error, sessionID);
    }
  };
  const reviewRecordAction = (sessionID, goal) => {
    if (!goal || !sessionID)
      return;
    try {
      const result = exportReview(goal, Date.now(), directoryFor(goal));
      const summary = reviewSummaryLine(result);
      const title = result.unique === 0 ? "nothing to review" : result.gaps > 0 ? "review written with gaps" : result.unknown > 0 ? "review unverifiable" : "review written";
      const variant = result.gaps > 0 || result.unknown > 0 ? "warning" : "success";
      safeToast({ title, message: `${result.path} \xB7 ${summary}`, variant, duration: TOAST_ACTION_MS, sessionID });
    } catch (error) {
      toastError("review failed", error, sessionID);
    }
  };
  const spendLedgerAction = (sessionID, goal) => {
    if (!goal || !sessionID)
      return;
    try {
      const result = exportSpendLedger(goal, Date.now(), directoryFor(goal));
      const summary = spendSummaryLine(result);
      const title = result.iterations === 0 ? "nothing to report" : result.measured < result.iterations ? "spend ledger written (partial)" : "spend ledger written";
      const variant = result.iterations === 0 || result.measured < result.iterations ? "warning" : "success";
      safeToast({ title, message: `${result.path} \xB7 ${summary}`, variant, duration: TOAST_ACTION_MS, sessionID });
    } catch (error) {
      toastError("spend report failed", error, sessionID);
    }
  };
  const sealRecordAction = (sessionID, goal) => {
    if (!goal || !sessionID)
      return;
    try {
      const result = exportSealedDossier(goal, Date.now(), directoryFor(goal));
      const summary = sealSummaryLine(result);
      const title = result.unique === 0 ? "nothing to seal" : result.clean === result.unique ? "record sealed" : "record sealed with gaps";
      const variant = result.clean === result.unique ? "success" : "warning";
      safeToast({ title, message: `${result.path} \xB7 ${summary}`, variant, duration: TOAST_ACTION_MS, sessionID });
      return result;
    } catch (error) {
      toastError("seal failed", error, sessionID);
      return;
    }
  };
  const dossierIndexAction = (sessionID) => {
    try {
      const directory = directoryFor();
      const result = exportDossierIndex(Date.now(), directory);
      const summary = dossierIndexSummaryLine(result);
      const title = result.artifacts === 0 ? "no artifacts found" : result.skipped > 0 ? "index written with gaps" : "dossier index written";
      const variant = result.artifacts === 0 || result.skipped > 0 ? "warning" : "success";
      safeToast({ title, message: `${result.path} \xB7 ${summary}`, variant, duration: TOAST_ACTION_MS, sessionID });
    } catch (error) {
      toastError("index failed", error, sessionID);
    }
  };
  return { exportDossier, verifyRecordAction, reachRecordAction, signRecordAction, attestSealedDossierAction, reviewRecordAction, spendLedgerAction, sealRecordAction, dossierIndexAction };
}

// src/core/dialog-keys.ts
var DIALOG_LINE_CELLS = 3;
var DIALOG_PAGE_CELLS = 15;
var SCROLL_END = Number.MAX_SAFE_INTEGER;
var safeRun = (fn) => {
  try {
    fn();
  } catch {}
};
var dialogStatusCommands = (deps) => {
  const enabled = () => deps.open();
  const typing = () => deps.findOpen?.() === true;
  const chordEnabled = () => deps.open() && !typing();
  return [
    {
      id: "goal.status.pin",
      title: "Goal status: toggle pinned condition",
      group: "Goal",
      bind: "p",
      enabled: chordEnabled,
      run: () => {
        if (typing())
          return false;
        safeRun(() => {
          deps.togglePin(deps.session());
        });
      }
    },
    {
      id: "goal.status.history",
      title: "Goal status: show or fold older iterations",
      group: "Goal",
      bind: "x",
      enabled: chordEnabled,
      run: () => {
        if (typing())
          return false;
        safeRun(() => {
          deps.toggleExpanded();
        });
      }
    },
    {
      id: "goal.status.copy",
      title: "Goal status: copy condition",
      group: "Goal",
      bind: "c",
      enabled: chordEnabled,
      run: () => {
        if (typing())
          return false;
        safeRun(() => {
          const text = deps.condition();
          if (!text)
            return;
          deps.copy(text, deps.session());
          deps.flashCopied();
        });
      }
    },
    {
      id: "goal.status.copy-evaluator-reason",
      title: "Goal status: copy evaluator reason",
      group: "Goal",
      bind: "r",
      enabled: chordEnabled,
      run: () => {
        if (typing())
          return false;
        safeRun(() => {
          const text = deps.reason();
          if (!text)
            return;
          deps.copy(text, deps.session(), "reason");
          deps.flashCopied();
        });
      }
    },
    ...deps.transcriptFor && deps.openTranscript ? [1, 2, 3, 4].map((row) => ({
      id: `goal.status.transcript-${row}`,
      title: `Goal status: open transcript of other session ${row}`,
      group: "Goal",
      bind: String(row),
      enabled: () => deps.open() && !typing() && Boolean(deps.transcriptFor?.(row)),
      run: () => {
        if (typing())
          return false;
        safeRun(() => {
          const id = deps.transcriptFor?.(row);
          if (id)
            deps.openTranscript?.(id);
        });
      }
    })) : [],
    ...deps.foreignMoreVisible && deps.toggleForeignMore ? [
      {
        id: "goal.status.elsewhere-more",
        title: "Goal status: show or fold the other sessions list",
        group: "Goal",
        bind: "m",
        enabled: () => deps.open() && !typing() && deps.foreignMoreVisible?.() === true,
        run: () => {
          if (typing())
            return false;
          safeRun(() => {
            deps.toggleForeignMore?.();
          });
        }
      }
    ] : [],
    ...deps.toggleView ? [
      {
        id: "goal.status.view-toggle",
        title: "Goal status: cycle the views (overview, iteration ledger, dossier)",
        group: "Goal",
        bind: "t",
        enabled: chordEnabled,
        run: () => {
          if (typing())
            return false;
          safeRun(() => {
            deps.toggleView?.();
          });
        }
      }
    ] : [],
    {
      id: "goal.status.scroll-up",
      title: "Goal status: scroll up",
      group: "Goal",
      bind: "up",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(-DIALOG_LINE_CELLS);
        });
      }
    },
    {
      id: "goal.status.scroll-down",
      title: "Goal status: scroll down",
      group: "Goal",
      bind: "down",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(DIALOG_LINE_CELLS);
        });
      }
    },
    {
      id: "goal.status.page-up",
      title: "Goal status: page up",
      group: "Goal",
      bind: "pageup",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(-DIALOG_PAGE_CELLS);
        });
      }
    },
    {
      id: "goal.status.page-down",
      title: "Goal status: page down",
      group: "Goal",
      bind: "pagedown",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollBy(DIALOG_PAGE_CELLS);
        });
      }
    },
    {
      id: "goal.status.home",
      title: "Goal status: scroll to start",
      group: "Goal",
      bind: "home",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollTo(0);
        });
      }
    },
    {
      id: "goal.status.end",
      title: "Goal status: scroll to end",
      group: "Goal",
      bind: "end",
      enabled,
      run: () => {
        safeRun(() => {
          deps.scrollTo(SCROLL_END);
        });
      }
    }
  ];
};
// src/tui-keymap.ts
function registerGlobalKeymap(deps) {
  const { addLayer, live, currentSession, entries, statusDialogOpen, setContextOpen, setHudSession, togglePin, copyToClipboard, requestStatus, requestClearGoal, runDossierAction, exportDossier, verifyRecordAction, reachRecordAction, signRecordAction, sealRecordAction, attestSealedDossierAction, reviewRecordAction, spendLedgerAction, dossierIndexAction } = deps;
  const hasLiveSession = () => Boolean(live(currentSession()));
  const hasCurrentGoal = () => Boolean(live(currentSession()) ?? entries()[currentSession() ?? ""]?.goal);
  addLayer(() => ({
    mode: "global",
    commands: [
      {
        id: "goal.status",
        title: "Goal: show status",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => requestStatus()
      },
      {
        id: "goal.clear",
        title: "Goal: clear",
        group: "Goal",
        palette: true,
        enabled: hasLiveSession,
        run: () => requestClearGoal(currentSession())
      },
      {
        id: "goal.loop.status",
        title: "Goal loop: show status",
        group: "Goal",
        palette: true,
        enabled: () => Boolean(live(currentSession())?.loopEnabled),
        run: () => requestStatus()
      },
      {
        id: "goal.hud.toggle",
        title: "Goal HUD: toggle card",
        group: "Goal",
        palette: true,
        enabled: () => hudArmEnabled(Boolean(live(currentSession())), statusDialogOpen()),
        run: () => {
          safeRun(() => {
            if (statusDialogOpen())
              return;
            const sessionID = currentSession();
            setContextOpen(false);
            setHudSession((current) => sessionID && current === sessionID ? undefined : sessionID);
          });
        }
      },
      {
        id: "goal.pin.toggle",
        title: "Goal: toggle pinned condition",
        group: "Goal",
        palette: true,
        enabled: hasLiveSession,
        run: () => safeRun(() => {
          togglePin(currentSession());
        })
      },
      {
        id: "goal.condition.copy",
        title: "Goal: copy condition",
        group: "Goal",
        palette: true,
        enabled: () => Boolean(live(currentSession()) ?? entries()[currentSession() ?? ""]?.goal?.condition),
        run: () => {
          safeRun(() => {
            const sessionID = currentSession();
            const goal = live(sessionID) ?? entries()[sessionID ?? ""]?.goal;
            if (goal?.condition && sessionID)
              copyToClipboard(goal.condition, sessionID);
          });
        }
      },
      {
        id: "goal.reason.copy",
        title: "Goal: copy evaluator reason",
        group: "Goal",
        palette: true,
        enabled: () => Boolean((live(currentSession()) ?? entries()[currentSession() ?? ""]?.goal)?.reason),
        run: () => {
          safeRun(() => {
            const sessionID = currentSession();
            const goal = live(sessionID) ?? entries()[sessionID ?? ""]?.goal;
            if (goal?.reason && sessionID)
              copyToClipboard(goal.reason, sessionID, "reason");
          });
        }
      },
      {
        id: "goal.summary.copy",
        title: "Goal: copy latest loop summary",
        group: "Goal",
        palette: true,
        enabled: () => Boolean((live(currentSession()) ?? entries()[currentSession() ?? ""]?.goal)?.loopHistory?.at(-1)?.summary),
        run: () => {
          safeRun(() => {
            const sessionID = currentSession();
            const goal = live(sessionID) ?? entries()[sessionID ?? ""]?.goal;
            const summary = goal?.loopHistory?.at(-1)?.summary;
            if (summary && sessionID)
              copyToClipboard(summary, sessionID, "summary");
          });
        }
      },
      {
        id: "goal.dossier.copy",
        title: "Goal: copy loop dossier (markdown)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => {
          safeRun(() => {
            const sessionID = currentSession();
            const goal = live(sessionID) ?? entries()[sessionID ?? ""]?.goal;
            if (goal && sessionID)
              copyToClipboard(buildLoopDossier(goal, Date.now()), sessionID, "dossier");
          });
        }
      },
      {
        id: "goal.dossier.export",
        title: "Goal: export loop dossier (markdown file)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => runDossierAction(exportDossier)
      },
      {
        id: "goal.dossier.verify",
        title: "Goal: verify the record (shas + markdown report)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => runDossierAction(verifyRecordAction)
      },
      {
        id: "goal.dossier.reach",
        title: "Goal: verify the record reaches HEAD (shas + markdown report)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => runDossierAction(reachRecordAction)
      },
      {
        id: "goal.dossier.sign",
        title: "Goal: verify the record's signatures (shas + markdown report)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => runDossierAction(signRecordAction)
      },
      {
        id: "goal.dossier.seal",
        title: "Goal: seal the dossier with a fresh attestation (file)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => runDossierAction(sealRecordAction)
      },
      {
        id: "goal.dossier.attest",
        title: "Goal: attest a sealed dossier against HEAD (drift report)",
        group: "Goal",
        palette: true,
        enabled: () => true,
        run: () => {
          safeRun(() => {
            attestSealedDossierAction(currentSession());
          });
        }
      },
      {
        id: "goal.dossier.review",
        title: "Goal: review the dossier in one file (every question git can answer)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => runDossierAction(reviewRecordAction)
      },
      {
        id: "goal.dossier.spend",
        title: "Goal: export the spend ledger (markdown report)",
        group: "Goal",
        palette: true,
        enabled: hasCurrentGoal,
        run: () => runDossierAction(spendLedgerAction)
      },
      {
        id: "goal.dossier.index",
        title: "Goal: index the exported dossier artifacts (markdown)",
        group: "Goal",
        palette: true,
        enabled: () => true,
        run: () => {
          safeRun(() => {
            dossierIndexAction(currentSession());
          });
        }
      },
      {
        id: "goal.loop.clear",
        title: "Goal loop: clear",
        group: "Goal",
        palette: true,
        enabled: () => Boolean(live(currentSession())?.loopEnabled),
        run: () => requestClearGoal(currentSession())
      }
    ]
  }));
}

// src/rpc.ts
import { Rpc } from "@opencode/plugin/rpc";
var sessionInput = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
  additionalProperties: false
};
var goal = { anyOf: [{ type: "object" }, { type: "null" }] };
var GoalRpc = Rpc.define({
  id: "goal",
  methods: {
    get: {
      input: sessionInput,
      output: { type: "object", properties: { goal }, required: ["goal"] }
    },
    list: {
      input: { type: "object", additionalProperties: false },
      output: { type: "object", properties: { goals: { type: "array", items: { type: "object" } } }, required: ["goals"] }
    },
    status: {
      input: sessionInput,
      output: { type: "object" }
    },
    clear: {
      input: sessionInput,
      output: { type: "object", properties: { cleared: { type: "boolean" } }, required: ["cleared"] }
    }
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" }, goal },
        required: ["sessionID", "goal"]
      }
    },
    notice: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          kind: { type: "string" },
          level: { type: "string", enum: ["info", "success", "warning", "error"] },
          title: { type: "string" },
          message: { type: "string" }
        },
        required: ["sessionID", "kind", "level", "title", "message"]
      }
    }
  }
});

// src/tui/app.tsx
var TICK_MS = 15000;
var ATTENTION_KINDS = new Set(["achieved", "impossible", "failed", "paused", "error"]);
var createTimerBookkeeping = () => {
  const intentTimers = new Map;
  const terminalTimers = new Set;
  const toolEventDisposers = [];
  let statusCopiedTimer;
  let clockTimer;
  return {
    noteIntent: (sessionID, ms, onExpire) => {
      const pending = intentTimers.get(sessionID);
      if (pending !== undefined)
        clearTimeout(pending);
      intentTimers.set(sessionID, setTimeout(() => {
        intentTimers.delete(sessionID);
        onExpire();
      }, ms));
    },
    noteTerminal: (ms, onExpire) => {
      const timer = setTimeout(() => {
        terminalTimers.delete(timer);
        onExpire();
      }, ms);
      terminalTimers.add(timer);
    },
    noteStatusCopy: (ms, onExpire) => {
      if (statusCopiedTimer)
        clearTimeout(statusCopiedTimer);
      statusCopiedTimer = setTimeout(onExpire, ms);
    },
    trackDisposers: (...disposers) => {
      toolEventDisposers.push(...disposers);
    },
    startClock: (tick, ms) => {
      if (clockTimer)
        clearInterval(clockTimer);
      clockTimer = setInterval(tick, ms);
    },
    dispose: () => {
      if (clockTimer)
        clearInterval(clockTimer);
      for (const dispose of toolEventDisposers)
        dispose();
      for (const pending of intentTimers.values())
        clearTimeout(pending);
      intentTimers.clear();
      if (statusCopiedTimer)
        clearTimeout(statusCopiedTimer);
      for (const pending of terminalTimers)
        clearTimeout(pending);
      terminalTimers.clear();
    }
  };
};
var logUiError = (where, error) => {
  try {
    console.error(`goal-loop: ${where}`, error);
  } catch {}
};
var refreshThenStorage = async (refresh, refreshFromStorage) => {
  try {
    if (await refresh())
      return true;
  } catch {}
  try {
    return await refreshFromStorage();
  } catch {
    return false;
  }
};
var elapsedOf = (g, receivedAt, nowMs) => g.status === "active" ? g.elapsedMs + Math.max(0, nowMs - (receivedAt ?? nowMs)) : g.elapsedMs;
var ClampedColumn = (props) => {
  const dimensions = useTerminalDimensions2();
  return (() => {
    var _el$ = _$createElement5("box");
    _$setProp5(_el$, "flexDirection", "column");
    _$setProp5(_el$, "height", "100%");
    _$setProp5(_el$, "paddingLeft", 1);
    _$setProp5(_el$, "paddingRight", 1);
    _$setProp5(_el$, "paddingBottom", 0);
    _$setProp5(_el$, "gap", 1);
    _$insert5(_el$, () => props.children);
    _$effect5((_$p) => _$setProp5(_el$, "maxHeight", Math.max(8, dimensions().height - 1), _$p));
    return _el$;
  })();
};
var AGENT_ICONS = {
  thinking: {
    nerd: "\uDB81\uDEA9",
    ascii: "*",
    label: "Thinking"
  },
  reading: {
    nerd: "\uDB80\uDE1E",
    ascii: "?",
    label: "Reading"
  },
  writing: {
    nerd: "\uDB80\uDFEB",
    ascii: "~",
    label: "Editing"
  },
  executing: {
    nerd: "\uF489",
    ascii: "$",
    label: "Running"
  },
  web: {
    nerd: "\uDB81\uDD9F",
    ascii: "@",
    label: "Fetching"
  },
  memory: {
    nerd: "\uDB80\uDEDA",
    ascii: "#",
    label: "Context"
  },
  waiting: {
    nerd: "\uDB80\uDFE4",
    ascii: "!",
    label: "Approval"
  },
  done: {
    nerd: "\uDB80\uDD2C",
    ascii: "+",
    label: "Done"
  },
  error: {
    nerd: "\uDB80\uDD56",
    ascii: "x",
    label: "Failed"
  },
  delegating: {
    nerd: "\uF0C0",
    ascii: "&",
    label: "Delegating"
  }
};
var READ = /read|grep|find|ls|cat|glob|inspect/;
var WRITE = /write|edit|patch|replace|create|delete/;
var EXEC = /bash|exec|run|shell|test|build/;
var WEB = /web|search|fetch|curl|http|scrape/;
var MEMORY = /memory|rag|embed|compact|history/;
var DELEGATE = /task|subagent|delegate|spawn|agent/;
var resolveToolIntent = (toolName) => {
  const name = typeof toolName === "string" ? toolName.toLowerCase() : "";
  if (DELEGATE.test(name))
    return "delegating";
  if (READ.test(name))
    return "reading";
  if (WRITE.test(name))
    return "writing";
  if (EXEC.test(name))
    return "executing";
  if (WEB.test(name))
    return "web";
  if (MEMORY.test(name))
    return "memory";
  return "thinking";
};
var intentGlyph = (intent, ascii = false) => (AGENT_ICONS[intent] ?? AGENT_ICONS.thinking)[ascii ? "ascii" : "nerd"];
var withIntentGlyph = (text, intent, ascii = false) => ({
  glyph: intentGlyph(intent, ascii),
  rest: text.slice(1)
});
var activityWord2 = (intent) => (AGENT_ICONS[intent] ?? AGENT_ICONS.thinking).label.toLowerCase();
var activityBadgeCells = (intent) => cellWidth(` ${activityWord2(intent)} `);
var intentAccent = (intent) => {
  switch (intent) {
    case "reading":
    case "web":
    case "delegating":
      return "info";
    case "writing":
    case "executing":
    case "waiting":
      return "warning";
    case "done":
      return "success";
    case "error":
      return "error";
    default:
      return "muted";
  }
};
var NO_ACTIVITY = {
  calls: {},
  notice: undefined
};
var applyIntentSignal = (map, signal) => {
  const current = map[signal.sessionID] ?? NO_ACTIVITY;
  let next;
  switch (signal.type) {
    case "tool-input":
      next = {
        calls: {
          ...current.calls,
          [signal.callID]: resolveToolIntent(signal.name)
        },
        notice: undefined
      };
      break;
    case "tool-progress":
      next = signal.callID in current.calls ? current : {
        calls: {
          ...current.calls,
          [signal.callID]: "executing"
        },
        notice: current.notice
      };
      break;
    case "tool-success": {
      if (!(signal.callID in current.calls)) {
        next = current;
        break;
      }
      const calls = {
        ...current.calls
      };
      delete calls[signal.callID];
      next = {
        calls,
        notice: current.notice
      };
      break;
    }
    case "tool-failed": {
      const calls = {
        ...current.calls
      };
      delete calls[signal.callID];
      next = {
        calls,
        notice: "error"
      };
      break;
    }
    case "permission-asked":
      next = {
        calls: current.calls,
        notice: "waiting"
      };
      break;
    case "permission-replied":
      next = current.notice === "waiting" ? {
        calls: current.calls,
        notice: undefined
      } : current;
      break;
    case "execution-started":
      next = {
        calls: {},
        notice: "thinking"
      };
      break;
    case "execution-succeeded":
      next = {
        calls: {},
        notice: "done"
      };
      break;
    case "execution-failed":
      next = {
        calls: {},
        notice: "error"
      };
      break;
    case "execution-interrupted":
      next = NO_ACTIVITY;
      break;
  }
  if (next === current)
    return map;
  return {
    ...map,
    [signal.sessionID]: next
  };
};
var intentForActivity = (activity) => {
  if (!activity)
    return;
  if (activity.notice)
    return activity.notice;
  const ids = Object.keys(activity.calls);
  const newest = ids[ids.length - 1];
  return newest === undefined ? undefined : activity.calls[newest];
};
var pillActivityIntent = (live, snapshot) => snapshot !== undefined && waitingOnSubagents(snapshot) ? "delegating" : live;
var INTENT_TTL_MS = 4000;
var fadeNotice = (map, sessionID) => {
  const current = map[sessionID];
  if (current === undefined || current.notice === undefined)
    return map;
  return {
    ...map,
    [sessionID]: {
      calls: current.calls,
      notice: undefined
    }
  };
};
var NOTICE_SIGNALS = new Set(["permission-asked", "execution-started", "execution-succeeded", "execution-failed", "tool-failed"]);
var app_default = Plugin.define({
  id: "goal-loop.tui",
  setup(context) {
    const timers = createTimerBookkeeping();
    const rpc = context.client.rpc(GoalRpc);
    const [entries, setEntries] = createSignal4({});
    const [now, setNow] = createSignal4(Date.now());
    const [statusDialogOpen, setStatusDialogOpen] = createSignal4(false);
    const [others, setOthers] = createSignal4([]);
    const [activity, setActivity] = createSignal4({});
    const noteSignal = (signal) => {
      const sid = signal.sessionID;
      if (!sid)
        return;
      setActivity((previous) => applyIntentSignal(previous, signal));
      if (!NOTICE_SIGNALS.has(signal.type))
        return;
      timers.noteIntent(sid, INTENT_TTL_MS, () => setActivity((previous) => fadeNotice(previous, sid)));
    };
    timers.trackDisposers(context.data.on("session.tool.input.started", (event) => noteSignal({
      type: "tool-input",
      sessionID: event.data.sessionID,
      callID: event.data.id,
      name: event.data.name
    })), context.data.on("session.tool.progress", (event) => noteSignal({
      type: "tool-progress",
      sessionID: event.data.sessionID,
      callID: event.data.id
    })), context.data.on("session.tool.success", (event) => noteSignal({
      type: "tool-success",
      sessionID: event.data.sessionID,
      callID: event.data.id
    })), context.data.on("session.tool.failed", (event) => noteSignal({
      type: "tool-failed",
      sessionID: event.data.sessionID,
      callID: event.data.id
    })), context.data.on("permission.asked", (event) => noteSignal({
      type: "permission-asked",
      sessionID: event.data.sessionID
    })), context.data.on("permission.replied", (event) => noteSignal({
      type: "permission-replied",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.started", (event) => noteSignal({
      type: "execution-started",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.succeeded", (event) => noteSignal({
      type: "execution-succeeded",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.failed", (event) => noteSignal({
      type: "execution-failed",
      sessionID: event.data.sessionID
    })), context.data.on("session.execution.interrupted", (event) => noteSignal({
      type: "execution-interrupted",
      sessionID: event.data.sessionID
    })));
    const sessionLabel = (sessionID) => {
      try {
        return context.data.session.get(sessionID)?.title ?? sessionID;
      } catch {
        return sessionID.slice(-12);
      }
    };
    const [dialogOthersStale, setDialogOthersStale] = createSignal4(false);
    const refreshOthers = () => rpc.list({}).then((result) => {
      const goals = parseListGoalOutput(result);
      if (!goals) {
        logUiError("refresh-others", "unparseable foreign-goals payload");
        setDialogOthersStale(true);
        return;
      }
      setOthers(goals);
      setDialogOthersStale(false);
    }).catch((error) => {
      logUiError("refresh-others", error);
      setDialogOthersStale(true);
    });
    const NOTICE_TRAIL_CAP = 8;
    const [noticeTrail, setNoticeTrail] = createSignal4({});
    const noteNotice = (notice) => {
      setNoticeTrail((previous) => {
        const tail = [...previous[notice.sessionID] ?? [], notice].slice(-NOTICE_TRAIL_CAP);
        return {
          ...previous,
          [notice.sessionID]: tail
        };
      });
    };
    const [statusDialogSession, setStatusDialogSession] = createSignal4(undefined);
    const [foreignMoreExpanded, setForeignMoreExpanded] = createSignal4(false);
    const [iterationsExpanded, setIterationsExpanded] = createSignal4(false);
    const [dialogView, setDialogView] = createSignal4("overview");
    const [dialogNoticeStale, setDialogNoticeStale] = createSignal4(false);
    const [statusFindOpen, setStatusFindOpen] = createSignal4(false);
    const [scrollRef, setScrollRef] = createSignal4(undefined);
    const requested = new Set;
    const REQUESTED_CAP = 256;
    const statusBody = (sessionID, fallback) => {
      const entry = () => entries()[sessionID];
      const goal = () => entry()?.goal ?? undefined;
      const elapsed = () => {
        const g = goal();
        return g ? elapsedOf(g, entry()?.receivedAt, now()) : 0;
      };
      const bodyProps = {
        goal: goal(),
        fallback,
        theme: context.theme,
        elapsedMs: elapsed,
        nowMs: () => now(),
        onCopyCondition: (condition) => copyToClipboard(condition, sessionID),
        onCopyReason: (reason) => copyToClipboard(reason, sessionID, "reason"),
        onCopySummary: (summary) => copyToClipboard(summary, sessionID, "summary"),
        onCopyAttestation: (line) => copyToClipboard(line, sessionID, "attestation"),
        onCopyTally: (line) => copyToClipboard(line, sessionID, "tally"),
        onCopyVerify: (tail) => copyToClipboard(tail, sessionID, "verify"),
        onCopyDossier: () => {
          const g = entries()[sessionID]?.goal;
          if (g)
            copyToClipboard(buildLoopDossier(g, Date.now()), sessionID, "dossier");
        },
        onSaveDossier: () => {
          const g = entries()[sessionID]?.goal;
          exportDossier(sessionID, g);
        },
        onVerifyDossier: () => {
          const g = entries()[sessionID]?.goal;
          return verifyRecordAction(sessionID, g);
        },
        onReachDossier: () => {
          const g = entries()[sessionID]?.goal;
          return reachRecordAction(sessionID, g);
        },
        onSignDossier: () => {
          const g = entries()[sessionID]?.goal;
          return signRecordAction(sessionID, g);
        },
        onSealDossier: () => {
          const g = entries()[sessionID]?.goal;
          return sealRecordAction(sessionID, g);
        },
        onCopyDossierSection: (_label, raw) => copyToClipboard(raw, sessionID, "section"),
        onViewTranscript: (target) => {
          try {
            context.ui.router.navigate({
              type: "session",
              sessionID: target
            });
          } catch {}
        },
        mono: reducedColor,
        expanded: () => iterationsExpanded(),
        onToggleExpanded: () => setIterationsExpanded((v) => !v),
        view: () => dialogView(),
        onViewChange: (v) => setDialogView(v),
        expandedOthers: () => foreignMoreExpanded(),
        onToggleExpandedOthers: () => setForeignMoreExpanded((v) => !v),
        noticeStale: () => dialogNoticeStale(),
        noticeOthersStale: () => dialogOthersStale(),
        trail: () => noticeTrail()[sessionID] ?? [],
        others: others(),
        sessionLabel
      };
      return _$createComponent4(StatusDialogBody, _$mergeProps(bodyProps, {
        onFindOpenChange: setStatusFindOpen
      }));
    };
    const closeStatusDialog = () => {
      try {
        context.ui.dialog.clear();
      } catch {}
      setStatusDialogOpen(false);
      setStatusDialogSession(undefined);
      setStatusFindOpen(false);
      setScrollRef(undefined);
    };
    const showStatusDialog = (sessionID, fallback) => {
      try {
        showStatusDialogInner(sessionID, fallback);
      } catch (error) {
        logUiError("status dialog failed", error);
        try {
          context.ui.toast.show({
            title: "goal plugin error (dialog)",
            message: userFacingError(error),
            variant: "error",
            duration: TOAST_DIALOG_ERROR_MS
          });
        } catch {}
      }
    };
    const showStatusDialogInner = (sessionID, fallback) => {
      setScrollRef(undefined);
      setStatusEscHovered(false);
      setContextOpen(false);
      setHudSession(undefined);
      setIterationsExpanded(false);
      setDialogNoticeStale(false);
      setDialogOthersStale(false);
      refresh(sessionID).then((fresh) => setDialogNoticeStale(!fresh)).catch(() => setDialogNoticeStale(true));
      refreshOthers();
      const looped = () => {
        const g = entries()[sessionID]?.goal;
        return Boolean(g && isLive(g.status) && g.loopEnabled);
      };
      const loopPosition = () => {
        const g = entries()[sessionID]?.goal;
        if (!g?.loopEnabled)
          return "";
        const iteration = g.loopIteration ?? 1;
        const cap = typeof g.loopMaxLoops === "number" && g.loopMaxLoops > 0 ? `/${g.loopMaxLoops}` : "";
        return ` \xB7 v${iteration}${cap}`;
      };
      context.ui.dialog.show(() => _$createComponent4(ErrorBoundary, {
        fallback: (error) => {
          logUiError("dialog render failed", error);
          return _$createComponent4(ClampedColumn, {
            get children() {
              return [(() => {
                var _el$9 = _$createElement5("text");
                _$insertNode4(_el$9, _$createTextNode4(`goal detail failed to render`));
                _$effect5((_p$) => {
                  var _v$5 = TextAttributes5.BOLD, _v$6 = context.theme.text.feedback.warning.base;
                  _v$5 !== _p$.e && (_p$.e = _$setProp5(_el$9, "attributes", _v$5, _p$.e));
                  _v$6 !== _p$.t && (_p$.t = _$setProp5(_el$9, "fg", _v$6, _p$.t));
                  return _p$;
                }, {
                  e: undefined,
                  t: undefined
                });
                return _el$9;
              })(), (() => {
                var _el$1 = _$createElement5("text");
                _$setProp5(_el$1, "wrapMode", "word");
                _$insert5(_el$1, () => userFacingError(error));
                _$effect5((_$p) => _$setProp5(_el$1, "fg", context.theme.text.muted, _$p));
                return _el$1;
              })(), (() => {
                var _el$10 = _$createElement5("text");
                _$insertNode4(_el$10, _$createTextNode4(`esc to close \xB7 your session is unaffected`));
                _$effect5((_$p) => _$setProp5(_el$10, "fg", context.theme.text.faint, _$p));
                return _el$10;
              })()];
            }
          });
        },
        get children() {
          return _$createComponent4(ClampedColumn, {
            get children() {
              return [(() => {
                var _el$2 = _$createElement5("box"), _el$3 = _$createElement5("text"), _el$4 = _$createTextNode4(` /goal`), _el$5 = _$createElement5("box"), _el$6 = _$createElement5("text");
                _$insertNode4(_el$2, _el$3);
                _$insertNode4(_el$2, _el$5);
                _$setProp5(_el$2, "flexDirection", "row");
                _$setProp5(_el$2, "justifyContent", "space-between");
                _$setProp5(_el$2, "gap", 2);
                _$insertNode4(_el$3, _el$4);
                _$insert5(_el$3, () => goalGlyph(motionDisabled(process.env)), _el$4);
                _$insert5(_el$3, (() => {
                  var _c$ = _$memo5(() => !!looped());
                  return () => _c$() ? ` \xB7 loop${loopPosition()}` : "";
                })(), null);
                _$insertNode4(_el$5, _el$6);
                _$setProp5(_el$5, "flexShrink", 0);
                _$setProp5(_el$5, "paddingLeft", 1);
                _$setProp5(_el$5, "paddingRight", 1);
                _$setProp5(_el$5, "onMouseUp", (event) => {
                  if (event.button !== 0)
                    return;
                  event.stopPropagation();
                  closeStatusDialog();
                });
                _$setProp5(_el$5, "onMouseOver", () => setStatusEscHovered(true));
                _$setProp5(_el$5, "onMouseOut", () => setStatusEscHovered(false));
                _$insertNode4(_el$6, _$createTextNode4(`esc`));
                _$effect5((_p$) => {
                  var _v$ = TextAttributes5.BOLD, _v$2 = context.theme.text.base, _v$3 = statusEscHovered() ? context.theme.text.base : context.theme.text.muted, _v$4 = statusEscHovered() ? TextAttributes5.BOLD : undefined;
                  _v$ !== _p$.e && (_p$.e = _$setProp5(_el$3, "attributes", _v$, _p$.e));
                  _v$2 !== _p$.t && (_p$.t = _$setProp5(_el$3, "fg", _v$2, _p$.t));
                  _v$3 !== _p$.a && (_p$.a = _$setProp5(_el$6, "fg", _v$3, _p$.a));
                  _v$4 !== _p$.o && (_p$.o = _$setProp5(_el$6, "attributes", _v$4, _p$.o));
                  return _p$;
                }, {
                  e: undefined,
                  t: undefined,
                  a: undefined,
                  o: undefined
                });
                return _el$2;
              })(), (() => {
                var _el$8 = _$createElement5("scrollbox");
                _$use2((el) => setScrollRef(el), _el$8);
                _$setProp5(_el$8, "scrollX", false);
                _$setProp5(_el$8, "flexGrow", 1);
                _$setProp5(_el$8, "stickyScroll", false);
                _$setProp5(_el$8, "contentOptions", {
                  minHeight: 0
                });
                _$insert5(_el$8, () => statusBody(sessionID, fallback));
                _$effect5((_$p) => _$setProp5(_el$8, "verticalScrollbarOptions", {
                  trackOptions: scrollbarTrackOptions(context.theme, reducedColor),
                  showArrows: false
                }, _$p));
                return _el$8;
              })(), _$createComponent4(DialogFooter, {
                get theme() {
                  return context.theme;
                },
                mono: reducedColor,
                pinned: () => isPinned(sessionID),
                copied: statusCopied,
                onCopy: () => {
                  copyToClipboard(entries()[sessionID]?.goal?.condition ?? fallback, sessionID);
                  flashStatusCopied();
                },
                onTogglePin: () => togglePin(sessionID),
                onClear: () => requestClearGoal(sessionID)
              })];
            }
          });
        }
      }), () => {
        setStatusDialogOpen(false);
        setStatusDialogSession(undefined);
        setStatusFindOpen(false);
        setScrollRef(undefined);
      });
      context.ui.dialog.set({
        size: "xlarge",
        centered: true
      });
      setStatusDialogOpen(true);
      setStatusDialogSession(sessionID);
    };
    const at = (sessionID) => {
      try {
        const location = context.data.session.get(sessionID)?.location ?? context.location;
        return location ? {
          location
        } : undefined;
      } catch {
        try {
          return context.location ? {
            location: context.location
          } : undefined;
        } catch {
          return;
        }
      }
    };
    const [terminalAcks, setTerminalAcks] = createSignal4({});
    const [flashing, setFlashing] = createSignal4(new Set);
    const [landing, setLanding] = createSignal4(new Set);
    const noteLanding = (sessionID) => {
      setLanding((previous) => new Set(previous).add(sessionID));
      timers.noteTerminal(LANDING_ACK_MS, () => setLanding((previous) => {
        if (!previous.has(sessionID))
          return previous;
        const next = new Set(previous);
        next.delete(sessionID);
        return next;
      }));
    };
    const releaseCompletion = (sessionID) => {
      try {
        if (getHudSession() === sessionID)
          setHudSession(undefined);
        setContextOpen(false);
        setContextIndex(0);
        dropPin(sessionID);
      } catch {}
    };
    const noteTerminal = (sessionID, goal) => {
      const ack = {
        goal,
        at: Date.now()
      };
      setTerminalAcks((previous) => ({
        ...previous,
        [sessionID]: ack
      }));
      if (goal.status === "achieved") {
        setFlashing((previous) => new Set(previous).add(sessionID));
        timers.noteTerminal(ACK_FLASH_MS, () => setFlashing((previous) => {
          if (!previous.has(sessionID))
            return previous;
          const next = new Set(previous);
          next.delete(sessionID);
          return next;
        }));
      }
      timers.noteTerminal(TERMINAL_ACK_MS, () => setTerminalAcks((previous) => {
        if (previous[sessionID]?.at !== ack.at)
          return previous;
        const next = {
          ...previous
        };
        delete next[sessionID];
        return next;
      }));
    };
    const dropTerminal = (sessionID) => {
      setTerminalAcks((previous) => {
        if (!previous[sessionID])
          return previous;
        const next = {
          ...previous
        };
        delete next[sessionID];
        return next;
      });
      setFlashing((previous) => {
        if (!previous.has(sessionID))
          return previous;
        const next = new Set(previous);
        next.delete(sessionID);
        return next;
      });
      setLanding((previous) => {
        if (!previous.has(sessionID))
          return previous;
        const next = new Set(previous);
        next.delete(sessionID);
        return next;
      });
    };
    const refresh = makeGoalRefresh({
      get: (sessionID) => rpc.get({
        sessionID
      }, at(sessionID)),
      put: (sessionID, goal) => put(sessionID, goal, true)
    });
    const goalMirror = process.env.OPENCODE_GOAL_MIRROR === "0" ? undefined : createGoalMirror();
    const refreshFromStorage = async (sessionID) => {
      try {
        const goal = goalMirror?.read(sessionID, context.location?.directory);
        if (goal === undefined)
          return false;
        put(sessionID, goal, true);
        return true;
      } catch {
        return false;
      }
    };
    const planningSeenAt = new Map;
    const put = (sessionID, goal, fromPull = false) => {
      let planningInFlight = false;
      try {
        const previous = entries()[sessionID]?.goal;
        if (isPlanningSnapshot(goal, sessionID)) {
          planningSeenAt.set(sessionID, Date.now());
          if (planningSeenAt.size > 64)
            planningSeenAt.clear();
        }
        planningInFlight = shouldKeepPlanningPlaceholder(previous, goal, sessionID, fromPull);
        if (!planningInFlight && fromPull && isStalePlanningPull(planningSeenAt.get(sessionID), goal, Date.now()))
          planningInFlight = true;
        const unchanged = previous && goal ? goalsEqual(previous, goal) : false;
        const wasLive = previous != null && isLive(previous.status);
        const nowTerminal = goal !== null && goal !== undefined && !isLive(goal.status);
        const gone = goal === null || goal === undefined || nowTerminal;
        if (!planningInFlight && !unchanged && wasLive && gone) {
          releaseCompletion(sessionID);
          if (goal && goal.status !== "cleared")
            noteTerminal(sessionID, goal);
        } else if (goal && isLive(goal.status)) {
          dropTerminal(sessionID);
        }
        const previousCompact = previous?.loopCompact;
        const wasPending = previousCompact !== undefined && previousCompact.landedAt === undefined;
        if (!unchanged && goal && goal.loopCompact?.landedAt !== undefined && wasPending)
          noteLanding(sessionID);
      } catch {}
      if (planningInFlight)
        return;
      const mergedGoal = preserveCarriedFields(entries()[sessionID]?.goal, goal);
      const mergedNow = Date.now();
      return setEntries((previous) => applySnapshot(previous, sessionID, mergedGoal, mergedNow, statusDialogSession()));
    };
    const ensure = (sessionID) => {
      if (requested.has(sessionID))
        return;
      if (requested.size >= REQUESTED_CAP)
        requested.clear();
      requested.add(sessionID);
      refresh(sessionID).then((ok) => {
        if (!ok) {
          requested.delete(sessionID);
          refreshFromStorage(sessionID).catch(() => {});
        }
      }).catch(() => requested.delete(sessionID));
    };
    const live = (sessionID) => {
      try {
        if (!sessionID)
          return;
        ensure(sessionID);
        const goal = entries()[sessionID]?.goal;
        return goal && isLive(goal.status) ? goal : undefined;
      } catch {
        return;
      }
    };
    const currentSession = () => {
      try {
        const route = context.ui.router.current();
        return route.type === "session" ? route.sessionID : undefined;
      } catch {
        return;
      }
    };
    const safeToast = (options) => {
      try {
        context.ui.toast.show({
          ...options,
          variant: options.variant ?? "info"
        });
      } catch {}
    };
    const toastError = (title, error, sessionID, detail) => {
      logUiError(title, error);
      safeToast({
        title,
        message: detail ? `${detail}: ${userFacingError(error)}` : userFacingError(error),
        variant: "error",
        duration: TOAST_ERROR_MS,
        sessionID
      });
    };
    const onNotice = (notice) => {
      try {
        onNoticeInner(notice);
      } catch {
        safeToast({
          title: "goal plugin notice handler failed",
          message: "see logs",
          variant: "error",
          duration: TOAST_WARNING_MS
        });
      }
    };
    const onNoticeInner = (notice) => {
      noteNotice(notice);
      const here = currentSession() === notice.sessionID;
      if (notice.kind === "status") {
        showStatusDialog(notice.sessionID, notice.message);
        return;
      }
      const important = ATTENTION_KINDS.has(notice.kind);
      if (!here && !important)
        return;
      safeToast({
        title: `${goalGlyph(motionDisabled(process.env))} ${notice.title}`,
        message: notice.message,
        variant: notice.level,
        sessionID: notice.sessionID,
        duration: notice.level === "error" || notice.level === "warning" ? TOAST_WARNING_MS : TOAST_NOTICE_MS
      });
      if (important)
        try {
          context.attention.notify({
            title: `OpenCode \xB7 ${notice.title}`,
            message: notice.message,
            notification: {
              when: "blurred"
            },
            sound: {
              name: notice.kind === "achieved" ? "done" : "error",
              when: "blurred"
            }
          }).catch(() => {});
        } catch {}
    };
    const pumpController = new AbortController;
    const PUMP_GENERATION_KEY = "__opencodeGoalTuiRpcPump__";
    const pumpGeneration = globalThis[PUMP_GENERATION_KEY];
    if (pumpGeneration instanceof AbortController)
      pumpGeneration.abort();
    globalThis[PUMP_GENERATION_KEY] = pumpController;
    const handleChangedEvent = (event) => {
      try {
        const parsed = parseChangedEvent(event?.data);
        const local = context.location?.directory;
        if (parsed && parsed.goal && local && !sameDirectory(parsed.goal.directory, local))
          return;
        if (parsed)
          put(parsed.sessionID, parsed.goal);
        if (statusDialogOpen())
          refreshOthers();
      } catch {}
    };
    const handleNoticeEvent = (event) => {
      try {
        const notice = parseNotice(event?.data);
        if (notice)
          onNotice(notice);
      } catch {}
    };
    const reconnectCatchUp = () => {
      for (const sessionID of staleUnprovenSessionIDs(entries(), Date.now(), 0)) {
        refreshThenStorage(() => refresh(sessionID), () => refreshFromStorage(sessionID));
      }
      if (statusDialogOpen())
        refreshOthers();
    };
    const pumpSleep = (ms, signal) => new Promise((resolve) => {
      if (signal.aborted)
        return resolve();
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener("abort", onAbort, {
        once: true
      });
    });
    pumpRpcEvent({
      name: "changed",
      signal: pumpController.signal,
      subscribe: () => rpc.events.subscribe("changed", {
        signal: pumpController.signal
      }),
      handle: handleChangedEvent,
      catchUp: reconnectCatchUp,
      sleep: pumpSleep
    });
    pumpRpcEvent({
      name: "notice",
      signal: pumpController.signal,
      subscribe: () => rpc.events.subscribe("notice", {
        signal: pumpController.signal
      }),
      handle: handleNoticeEvent,
      sleep: pumpSleep
    });
    const repulling = new Set;
    const repullStale = (sessionID) => {
      if (repulling.has(sessionID))
        return;
      repulling.add(sessionID);
      refreshThenStorage(() => refresh(sessionID), () => refreshFromStorage(sessionID)).finally(() => repulling.delete(sessionID));
    };
    timers.startClock(() => {
      if (Object.values(entries()).some((entry) => entry.goal?.status === "active"))
        setNow(Date.now());
      const staleNow = Date.now();
      for (const sessionID of staleUnprovenSessionIDs(entries(), staleNow))
        repullStale(sessionID);
      for (const sessionID of staleRecentlyTerminalSessionIDs(entries(), staleNow))
        repullStale(sessionID);
      setEntries((previous) => dropSessions(previous, expiredTerminalSessionIDs(previous, staleNow, statusDialogSession()), statusDialogSession()));
      if (statusDialogOpen())
        refreshOthers();
    }, TICK_MS);
    const [pinned, setPinned] = createSignal4(new Set);
    const isPinned = (sessionID) => Boolean(sessionID && pinned().has(sessionID));
    const togglePin = (sessionID) => {
      if (!sessionID)
        return;
      setPinned((previous) => {
        const next = new Set(previous);
        if (next.has(sessionID))
          next.delete(sessionID);
        else
          next.add(sessionID);
        return next;
      });
    };
    const dropPin = (sessionID) => {
      if (!sessionID)
        return;
      setPinned((previous) => {
        if (!previous.has(sessionID))
          return previous;
        const next = new Set(previous);
        next.delete(sessionID);
        return next;
      });
    };
    const motionOk = !motionDisabled(process.env);
    const reducedColor = !motionOk;
    const [breathPhase, setBreathPhase] = createSignal4(0);
    const [getHudSession, setHudSession] = createSignal4(undefined);
    const [statusCopied, setStatusCopied] = createSignal4(false);
    const [contextOpen, setContextOpen] = createSignal4(false);
    const [contextIndex, setContextIndex] = createSignal4(0);
    const MENU_WIRING = {
      copy: true,
      dossier: true
    };
    const contextRowsFor = (sessionID, wiring) => {
      try {
        const goal = sessionID ? entries()[sessionID]?.goal : undefined;
        return contextMenuRows({
          hasReason: Boolean(goal?.reason) && wiring.copy,
          hasSummary: Boolean(goal?.loopHistory?.at(-1)?.summary) && wiring.copy,
          hasDossier: Boolean(goal) && wiring.copy && wiring.dossier
        });
      } catch {
        return contextMenuRows({
          hasReason: false,
          hasSummary: false,
          hasDossier: false
        });
      }
    };
    const activateContextMenu = (sessionID) => {
      try {
        if (!sessionID)
          return;
        const goal = entries()[sessionID]?.goal;
        const rows = contextRowsFor(sessionID, MENU_WIRING);
        const row = rows[contextIndex()] ?? rows[0];
        if (!row || !row.enabled)
          return;
        switch (row.id) {
          case CONTEXT_MENU_COPY_CONDITION:
            if (goal?.condition)
              copyToClipboard(goal.condition, sessionID);
            break;
          case CONTEXT_MENU_COPY_REASON:
            if (goal?.reason)
              copyToClipboard(goal.reason, sessionID, "reason");
            break;
          case CONTEXT_MENU_COPY_SUMMARY: {
            const summary = goal?.loopHistory?.at(-1)?.summary;
            if (summary)
              copyToClipboard(summary, sessionID, "summary");
            break;
          }
          case CONTEXT_MENU_COPY_DOSSIER:
            if (goal)
              copyToClipboard(buildLoopDossier(goal, Date.now()), sessionID, "dossier");
            break;
          case CONTEXT_MENU_SAVE_DOSSIER:
            exportDossier(sessionID, goal);
            break;
          case CONTEXT_MENU_CLEAR:
            setContextOpen(false);
            setHudSession(undefined);
            requestClearGoal(sessionID);
            return;
        }
        setContextOpen(false);
        setContextIndex(0);
      } catch {}
    };
    const [statusEscHovered, setStatusEscHovered] = createSignal4(false);
    const flashStatusCopied = () => {
      setStatusCopied(true);
      timers.noteStatusCopy(COPY_ACK_MS, () => setStatusCopied(false));
    };
    const copyLabel = {
      condition: {
        title: "condition copied",
        message: "goal condition is on the clipboard"
      },
      reason: {
        title: "reason copied",
        message: "the evaluator's reason is on the clipboard"
      },
      summary: {
        title: "summary copied",
        message: "the iteration summary is on the clipboard"
      },
      verify: {
        title: "verify tail copied",
        message: "the verifier output tail is on the clipboard"
      },
      dossier: {
        title: "dossier copied",
        message: "the loop dossier markdown is on the clipboard"
      },
      section: {
        title: "section copied",
        message: "the quoted dossier section is on the clipboard"
      },
      attestation: {
        title: "attestation copied",
        message: "the iteration attestation line is on the clipboard"
      },
      tally: {
        title: "tally copied",
        message: "the loop final tally line is on the clipboard"
      }
    };
    const copyToClipboard = (text, sessionID, what = "condition") => {
      try {
        const ok = context.renderer.copyToClipboardOSC52(text);
        const label = copyLabel[what];
        safeToast({
          title: ok ? label.title : "copy unavailable",
          message: ok ? label.message : "the terminal refused OSC52 clipboard access",
          variant: ok ? "success" : "warning",
          duration: TOAST_COPY_MS,
          sessionID
        });
      } catch (error) {
        toastError("copy failed", error, sessionID);
      }
    };
    const {
      exportDossier,
      verifyRecordAction,
      reachRecordAction,
      signRecordAction,
      attestSealedDossierAction,
      reviewRecordAction,
      spendLedgerAction,
      sealRecordAction,
      dossierIndexAction
    } = createDossierActions({
      copyToClipboard: (report) => {
        try {
          return context.renderer.copyToClipboardOSC52(report);
        } catch {
          return false;
        }
      },
      safeToast,
      toastError,
      directory: context.location?.directory
    });
    const requestClearGoal = (sessionID) => {
      if (!sessionID)
        return;
      try {
        const g = live(sessionID) ?? entries()[sessionID]?.goal;
        const message = g?.loopEnabled ? `Clear the armed loop (iteration ${g.loopIteration ?? 1}${typeof g.loopMaxLoops === "number" && g.loopMaxLoops > 0 ? ` of at most ${g.loopMaxLoops}` : ""}) and its full history? This cannot be undone.` : "Clear the armed goal and its history? This cannot be undone.";
        context.ui.dialog.confirm({
          title: "Clear goal",
          message,
          label: {
            confirm: "clear goal",
            cancel: "keep"
          }
        }).then((ok) => {
          if (ok !== true)
            return;
          const clearFailed = (error) => toastError("clear failed", error, sessionID);
          try {
            rpc.clear({
              sessionID
            }, at(sessionID)).catch(clearFailed);
          } catch (error) {
            clearFailed(error);
          }
        }).catch(() => {});
      } catch {}
    };
    const openDashboard = (sessionID) => {
      if (!sessionID)
        return;
      try {
        const g = entries()[sessionID]?.goal;
        showStatusDialog(sessionID, g?.condition ?? "goal");
      } catch {}
    };
    context.ui.slot({
      append: "session.composer.top",
      render: (props) => {
        const [hovered, setHovered] = createSignal4(false);
        const goal = createMemo3(() => {
          try {
            return live(props.sessionID);
          } catch {
            return;
          }
        });
        const terminal = () => {
          try {
            return props.sessionID ? terminalAcks()[props.sessionID]?.goal : undefined;
          } catch {
            return;
          }
        };
        const showing = () => goal() ?? terminal();
        const elapsed = () => {
          try {
            const g = goal();
            if (!g || !props.sessionID)
              return 0;
            return elapsedOf(g, entries()[props.sessionID]?.receivedAt, now());
          } catch {
            return 0;
          }
        };
        const landingNow = () => props.sessionID !== undefined && landing().has(props.sessionID);
        const pillIntent = () => pillActivityIntent(activeIntent(), goal());
        const badgeCells = () => {
          const intent = pillIntent();
          return intent ? activityBadgeCells(intent) : 0;
        };
        const pill = () => {
          try {
            const g = goal();
            const landingSfx = () => landingSuffix(motionDisabled(process.env));
            const budget = Math.max(8, mountWidthOr() - 1 - (landingNow() ? cellWidth(landingSfx()) : 0) - 2 - badgeCells());
            if (g)
              return pillModel(g, elapsed(), motionDisabled(process.env), budget, motionOk ? breathPhase() : undefined);
            const t = terminal();
            return t ? terminalPill(t, t.elapsedMs, motionDisabled(process.env), budget) : undefined;
          } catch {
            return;
          }
        };
        const dimensions = useTerminalDimensions2();
        const pinnedNow = () => isPinned(props.sessionID);
        const pillText = () => {
          const model = pill();
          if (!model)
            return "";
          const landed = landingNow() ? landingSuffix(motionDisabled(process.env)) : "";
          const base = model.text + landed;
          if (!pinnedNow())
            return base;
          const g = goal();
          return g ? base + pinSuffix(g.condition, pinBudget(mountWidthOr(), base, badgeCells()), motionDisabled(process.env)) : base;
        };
        const activeIntent = () => {
          const intent = props.sessionID ? intentForActivity(activity()[props.sessionID]) : undefined;
          if (!intent)
            return;
          const g = goal();
          if (!g || g.status !== "active" || isRetryStuck(g) || g.waiting === true || g.queued === true)
            return;
          return intent;
        };
        const pillCells = () => {
          const text = pillText();
          const override = pillIntent();
          if (!override)
            return {
              glyph: text.slice(0, 1),
              rest: text.slice(1)
            };
          return withIntentGlyph(text, override, motionDisabled(process.env));
        };
        const activityWordText = () => {
          const intent = pillIntent();
          return intent ? ` ${activityWord2(intent)} ` : "";
        };
        const glyphColor = () => {
          const intent = pillIntent();
          if (!intent || motionDisabled(process.env))
            return color();
          switch (intentAccent(intent)) {
            case "info":
              return context.theme.text.feedback.info.base;
            case "warning":
              return context.theme.text.feedback.warning.base;
            case "success":
              return context.theme.text.feedback.success?.base ?? context.theme.text.feedback.info.base;
            case "error":
              return context.theme.text.feedback.error?.base ?? context.theme.text.feedback.warning.base;
            default:
              return context.theme.text.muted;
          }
        };
        const workingNow = () => {
          const g = goal();
          return g !== undefined && g.status === "active" && g.waiting !== true && !isRetryStuck(g);
        };
        const motionFlags = () => {
          const g = goal();
          return {
            evaluating: g?.evaluating === true,
            hot: g !== undefined && isCompactHot(g),
            flashing: props.sessionID !== undefined && flashing().has(props.sessionID),
            landing: landingNow()
          };
        };
        const animated = () => pillMotionNeeded({
          ...motionFlags(),
          working: workingNow()
        });
        createEffect2(() => {
          if (animated() && motionOk) {
            const timer = setInterval(() => setBreathPhase((phase) => (phase + 1) % 4), BREATH_PHASE_MS);
            onCleanup3(() => clearInterval(timer));
            return;
          }
          setBreathPhase(0);
        });
        const transientNow = () => pillMotionNeeded(motionFlags());
        const pillAttrs = () => {
          const hoverBold = hovered() ? TextAttributes5.BOLD : 0;
          const g = goal();
          const peak = motionOk ? breathCrest(breathPhase()) && transientNow() : g?.evaluating === true || g !== undefined && isCompactHot(g);
          const attrs = hoverBold | (peak ? TextAttributes5.BOLD : 0);
          return attrs === 0 ? undefined : attrs;
        };
        const color = () => {
          if (reducedColor)
            return context.theme.text.muted;
          if (landingNow())
            return context.theme.text.feedback.info.base;
          const tone = pill()?.tone;
          if (tone === "paused" || tone === "hot" || tone === "retrying" || tone === "impossible")
            return context.theme.text.feedback.warning.base;
          if (tone === "failed")
            return context.theme.text.feedback.error?.base ?? context.theme.text.feedback.warning.base;
          if (tone === "evaluating" || tone === "waiting")
            return context.theme.text.feedback.info.base;
          if (tone === "achieved")
            return achievedAckAccentColor(context.theme, (terminal() ?? goal())?.history, false);
          return context.theme.text.muted;
        };
        const [mountWidth, setMountWidth] = createSignal4(undefined);
        const mountWidthOr = () => mountWidth() ?? dimensions().width;
        const cardFor = () => {
          const g = showing();
          return g && getHudSession() === props.sessionID ? g : undefined;
        };
        createEffect2(() => {
          if (!cardFor())
            setMountWidth(undefined);
        });
        const maxCardRows = () => Math.max(8, dimensions().height - 2);
        const maxBodyRows = () => Math.max(8, maxCardRows() - 1);
        const cardRows = () => {
          const g = cardFor();
          return g ? hudCardRows(g, contextOpen(), maxBodyRows(), mountWidthOr()) : 0;
        };
        const toggleHud = () => {
          try {
            if (statusDialogOpen())
              return;
            setContextOpen(false);
            setHudSession((current) => props.sessionID && current === props.sessionID ? undefined : props.sessionID);
          } catch {}
        };
        return _$createComponent4(ErrorBoundary, {
          fallback: () => _$createElement5("box"),
          get children() {
            return _$createComponent4(Show4, {
              get when() {
                return showing();
              },
              get children() {
                return [(() => {
                  var _el$12 = _$createElement5("box"), _el$13 = _$createElement5("text"), _el$14 = _$createElement5("text"), _el$15 = _$createElement5("text");
                  _$insertNode4(_el$12, _el$13);
                  _$insertNode4(_el$12, _el$14);
                  _$insertNode4(_el$12, _el$15);
                  _$setProp5(_el$12, "position", "absolute");
                  _$setProp5(_el$12, "top", -1);
                  _$setProp5(_el$12, "left", 0);
                  _$setProp5(_el$12, "height", 1);
                  _$setProp5(_el$12, "paddingLeft", 0);
                  _$setProp5(_el$12, "flexDirection", "row");
                  _$setProp5(_el$12, "onMouseOver", () => setHovered(true));
                  _$setProp5(_el$12, "onMouseOut", () => setHovered(false));
                  _$setProp5(_el$12, "onMouseUp", (event) => {
                    try {
                      if (!props.sessionID)
                        return;
                      if (event.button === 2)
                        openDashboard(props.sessionID);
                      else if (event.button === 0)
                        toggleHud();
                    } catch {}
                  });
                  _$setProp5(_el$13, "wrapMode", "none");
                  _$setProp5(_el$13, "flexShrink", 0);
                  _$insert5(_el$13, () => pillCells().glyph, null);
                  _$insert5(_el$13, activityWordText, null);
                  _$setProp5(_el$14, "wrapMode", "none");
                  _$insert5(_el$14, () => pillCells().rest);
                  _$setProp5(_el$15, "wrapMode", "none");
                  _$setProp5(_el$15, "flexShrink", 0);
                  _$insert5(_el$15, () => cardFor() ? " \u25BE" : " \u25B4");
                  _$effect5((_p$) => {
                    var _v$7 = glyphColor(), _v$8 = pillAttrs(), _v$9 = color(), _v$0 = pillAttrs(), _v$1 = context.theme.text.faint;
                    _v$7 !== _p$.e && (_p$.e = _$setProp5(_el$13, "fg", _v$7, _p$.e));
                    _v$8 !== _p$.t && (_p$.t = _$setProp5(_el$13, "attributes", _v$8, _p$.t));
                    _v$9 !== _p$.a && (_p$.a = _$setProp5(_el$14, "fg", _v$9, _p$.a));
                    _v$0 !== _p$.o && (_p$.o = _$setProp5(_el$14, "attributes", _v$0, _p$.o));
                    _v$1 !== _p$.i && (_p$.i = _$setProp5(_el$15, "fg", _v$1, _p$.i));
                    return _p$;
                  }, {
                    e: undefined,
                    t: undefined,
                    a: undefined,
                    o: undefined,
                    i: undefined
                  });
                  return _el$12;
                })(), _$createComponent4(Show4, {
                  get when() {
                    return cardFor();
                  },
                  children: (g) => (() => {
                    var _el$17 = _$createElement5("box");
                    _$use2((el) => {
                      el.onSizeChange = () => {
                        const w = el.width;
                        if (w > 0)
                          setMountWidth(w);
                      };
                      const w = el.width;
                      if (w > 0)
                        setMountWidth(w);
                    }, _el$17);
                    _$setProp5(_el$17, "position", "absolute");
                    _$setProp5(_el$17, "left", 0);
                    _$setProp5(_el$17, "right", 0);
                    _$setProp5(_el$17, "zIndex", 10);
                    _$insert5(_el$17, _$createComponent4(Show4, {
                      get when() {
                        return mountWidth() !== undefined;
                      },
                      get children() {
                        return _$createComponent4(HudCard, {
                          get goal() {
                            return g();
                          },
                          get width() {
                            return mountWidthOr();
                          },
                          get theme() {
                            return context.theme;
                          },
                          mono: reducedColor,
                          elapsedMs: elapsed,
                          onClose: () => {
                            setContextOpen(false);
                            setHudSession(undefined);
                          },
                          onDetails: () => {
                            setContextOpen(false);
                            openDashboard(props.sessionID);
                          },
                          onClear: () => {
                            setContextOpen(false);
                            setHudSession(undefined);
                            requestClearGoal(props.sessionID);
                          },
                          onCopyCondition: (condition) => copyToClipboard(condition, props.sessionID),
                          get contextOpen() {
                            return contextOpen();
                          },
                          get maxRows() {
                            return maxBodyRows();
                          },
                          onToggleContext: () => setContextOpen((v) => {
                            const next = !v;
                            if (next)
                              setContextIndex(0);
                            return next;
                          }),
                          menuSelected: () => contextIndex(),
                          menuRows: () => contextRowsFor(getHudSession(), MENU_WIRING),
                          onCloseMenu: () => {
                            setContextOpen(false);
                            setContextIndex(0);
                          },
                          onCopyReason: (reason) => copyToClipboard(reason, props.sessionID, "reason"),
                          onCopySummary: (summary) => copyToClipboard(summary, props.sessionID, "summary"),
                          onCopyDossier: () => {
                            const g = entries()[props.sessionID]?.goal;
                            if (g)
                              copyToClipboard(buildLoopDossier(g, Date.now()), props.sessionID, "dossier");
                          },
                          onSaveDossier: () => exportDossier(props.sessionID, entries()[props.sessionID]?.goal),
                          get pinned() {
                            return pinnedNow();
                          },
                          onTogglePin: () => togglePin(props.sessionID)
                        });
                      }
                    }));
                    _$effect5((_p$) => {
                      var _v$10 = -(1 + cardRows()), _v$11 = cardRows();
                      _v$10 !== _p$.e && (_p$.e = _$setProp5(_el$17, "top", _v$10, _p$.e));
                      _v$11 !== _p$.t && (_p$.t = _$setProp5(_el$17, "height", _v$11, _p$.t));
                      return _p$;
                    }, {
                      e: undefined,
                      t: undefined
                    });
                    return _el$17;
                  })()
                })];
              }
            });
          }
        });
      }
    });
    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      enabled: () => getHudSession() !== undefined && !statusDialogOpen(),
      commands: [{
        id: "goal.hud.dismiss",
        title: "Goal HUD: dismiss",
        group: "Goal",
        bind: "escape",
        enabled: () => getHudSession() !== undefined && !statusDialogOpen(),
        run: () => {
          try {
            if (contextOpen()) {
              setContextOpen(false);
              setContextIndex(0);
            } else {
              setHudSession(undefined);
            }
          } catch {}
        }
      }]
    }));
    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      enabled: () => getHudSession() !== undefined && !statusDialogOpen() && contextOpen(),
      commands: [{
        id: "goal.hud.menu-up",
        title: "Goal HUD menu: move up",
        group: "Goal",
        bind: "up",
        enabled: () => contextOpen(),
        run: () => {
          try {
            setContextIndex((v) => nextMenuIndex(v, -1, contextRowsFor(getHudSession(), MENU_WIRING)));
          } catch {}
        }
      }, {
        id: "goal.hud.menu-down",
        title: "Goal HUD menu: move down",
        group: "Goal",
        bind: "down",
        enabled: () => contextOpen(),
        run: () => {
          try {
            setContextIndex((v) => nextMenuIndex(v, 1, contextRowsFor(getHudSession(), MENU_WIRING)));
          } catch {}
        }
      }, {
        id: "goal.hud.menu-activate",
        title: "Goal HUD menu: activate the selected row",
        group: "Goal",
        bind: "enter",
        enabled: () => contextOpen(),
        run: () => activateContextMenu(getHudSession())
      }]
    }));
    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      enabled: () => statusDialogOpen(),
      commands: dialogStatusCommands({
        open: statusDialogOpen,
        findOpen: statusFindOpen,
        session: statusDialogSession,
        togglePin,
        toggleExpanded: () => setIterationsExpanded((v) => !v),
        condition: () => {
          const sessionID = statusDialogSession();
          return sessionID ? entries()[sessionID]?.goal?.condition : undefined;
        },
        reason: () => {
          const sessionID = statusDialogSession();
          return sessionID ? entries()[sessionID]?.goal?.reason : undefined;
        },
        transcriptFor: (row) => foreignLiveRows(others(), statusDialogSession())[row - 1]?.sessionID,
        openTranscript: (sessionID) => {
          try {
            context.ui.router.navigate({
              type: "session",
              sessionID
            });
          } catch {}
        },
        foreignMoreVisible: () => foreignLiveRows(others(), statusDialogSession()).length > FOREIGN_ROWS_VISIBLE,
        toggleForeignMore: () => setForeignMoreExpanded((v) => !v),
        toggleView: () => setDialogView((v) => v === "overview" ? "ledger" : v === "ledger" ? "dossier" : "overview"),
        copy: (text, sessionID, what) => copyToClipboard(text, sessionID, what),
        flashCopied: flashStatusCopied,
        scrollBy: (cells) => {
          scrollRef()?.scrollBy(cells);
        },
        scrollTo: (cell) => {
          scrollRef()?.scrollTo(cell);
        }
      })
    }));
    const requestStatus = () => {
      const sessionID = currentSession();
      if (sessionID)
        rpc.status({
          sessionID
        }, at(sessionID)).catch((error) => logUiError("status request failed", error));
    };
    const runDossierAction = (action) => {
      try {
        const sessionID = currentSession();
        const goal = live(sessionID) ?? entries()[sessionID ?? ""]?.goal;
        action(sessionID, goal);
      } catch {}
    };
    registerGlobalKeymap({
      addLayer: (factory) => context.keymap.layer(factory),
      live,
      currentSession,
      entries,
      statusDialogOpen,
      setContextOpen: (value) => setContextOpen(value),
      setHudSession: (value) => setHudSession(value),
      togglePin,
      copyToClipboard,
      requestStatus,
      requestClearGoal,
      runDossierAction,
      exportDossier,
      verifyRecordAction,
      reachRecordAction,
      signRecordAction,
      sealRecordAction,
      attestSealedDossierAction: (sessionID) => attestSealedDossierAction(sessionID, sessionID ? entries()[sessionID]?.goal : undefined),
      reviewRecordAction,
      spendLedgerAction,
      dossierIndexAction
    });
    return () => {
      timers.dispose();
      pumpController.abort();
      setTerminalAcks({});
      setFlashing(new Set);
      setLanding(new Set);
      setStatusDialogOpen(false);
      setStatusDialogSession(undefined);
      setStatusFindOpen(false);
      setScrollRef(undefined);
    };
  }
});
export {
  AGENT_ICONS,
  INTENT_TTL_MS,
  NOTICE_SIGNALS,
  NO_ACTIVITY,
  activityBadgeCells,
  activityWord2 as activityWord,
  applyIntentSignal,
  app_default as default,
  fadeNotice,
  intentAccent,
  intentForActivity,
  intentGlyph,
  pillActivityIntent,
  refreshThenStorage,
  resolveToolIntent,
  withIntentGlyph
};
