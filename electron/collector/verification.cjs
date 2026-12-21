// 抖店、罗盘、千川沿用各自的人工验证和复核流程；共享识别范围，不把普通范围控件当成验证码。
const challenge = [
    '#captcha_container', '[id*="captcha" i]', '[class*="captcha" i]', '[class*="geetest" i]',
    '[class*="verify-slider" i]', '[id*="verify-slider" i]', '[class*="slider-verify" i]',
    '[class*="verify_slide" i]', '[class*="verify-bar-area" i]', '[class*="verify-wrap" i]',
    '[id*="verify_center" i]', '[class*="verify_center" i]', '[id*="verify-center" i]', '[class*="verify-center" i]',
    '[id*="verify_box" i]', '[class*="verify_box" i]', '[class*="yidun" i]', '[id*="geetest" i]',
    'iframe[src*="captcha" i]', 'iframe[src*="/verify" i]', 'iframe[src*="geetest" i]',
    '[aria-label*="滑块验证"]', '[title*="滑块验证"]', '[alt*="滑块验证"]',
    '[aria-label*="拖动滑块"]', '[title*="拖动滑块"]', '[alt*="拖动滑块"]',
    '[aria-label*="验证码"]', '[title*="验证码"]', '[alt*="验证码"]',
];
const challengeSelector = challenge.join(', ');
const visibleChallenge = challenge.map(selector => selector + ':visible').join(', ');

module.exports = { challengeSelector, visibleChallenge };
