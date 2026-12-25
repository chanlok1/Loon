// 蔚来签到与惊喜商城 - Loon 版
// 将此文件与 .plugin 配置一起导入/放入 Loon 可访问的本地脚本目录。
// 捕获模式：HTTP Request，保存 Authorization 与 User-Agent。
// 定时模式：Cron，执行每日签到、惊喜商城浏览及日签卡确认。

const NAME = "蔚来签到与惊喜商城";
const KEY_AUTH = "nio_authorization";
const KEY_UA = "nio_user_agent";
const BASE = "https://gateway-front-external.nio.com/moat/2001244";

function headerValue(headers, name) {
  const target = name.toLowerCase();
  const key = Object.keys(headers || {}).find(k => k.toLowerCase() === target);
  return key ? String(headers[key] || "") : "";
}
function parseJSON(text) {
  try { return JSON.parse(text || "{}"); } catch (_) { return {}; }
}
function isOK(json) {
  return json && (json.result_code === "success" || json.resultCode === "0000");
}
function errText(json, status) {
  const code = String((json && (json.result_code || json.resultCode)) || status || "unknown");
  if (/unauthor|invalid.*token|auth.*fail|login/i.test(code) || status === 401 || status === 403) {
    return "登录凭据已失效，请重新打开蔚来 App 福利中心";
  }
  return (json && (json.message || json.resultDesc || json.resultMsg)) || code;
}
function request(path, method, body, auth, ua, form, callback) {
  const headers = {
    Accept: "application/json, text/plain, */*",
    Authorization: auth,
    "User-Agent": ua,
    "Accept-Language": "zh-CN,zh-Hans;q=0.9",
    Origin: "null"
  };
  let payload;
  if (body !== undefined) {
    if (form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      payload = Object.keys(body).map(k => encodeURIComponent(k) + "=" + encodeURIComponent(body[k])).join("&");
    } else {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
  }
  $httpClient[method.toLowerCase()]({
    url: BASE + path,
    headers: headers,
    body: payload,
    timeout: 15000
  }, function (error, response, data) {
    if (error) return callback(new Error(String(error)));
    const status = response ? (response.status || response.statusCode || 0) : 0;
    const json = parseJSON(data);
    console.log(NAME + " " + path.split("?")[0] + " HTTP " + status);
    if (status < 200 || status >= 300) return callback(new Error(errText(json, status)));
    callback(null, json);
  });
}

// Request-header 捕获：只读请求头，原请求照常放行。
if (typeof $request !== "undefined") {
  try {
    const auth = headerValue($request.headers, "Authorization");
    const ua = headerValue($request.headers, "User-Agent");
    if (auth) {
      const changed = $persistentStore.read(KEY_AUTH) !== auth;
      const savedAuth = $persistentStore.write(auth, KEY_AUTH);
      if (ua) $persistentStore.write(ua, KEY_UA);
      if (savedAuth && changed) {
        $notification.post(NAME, "凭据获取成功", "Authorization 已保存，可以关闭「凭据捕获」开关。");
      }
      if (!savedAuth) console.log(NAME + " Authorization 保存失败");
    }
  } catch (e) {
    console.log(NAME + " 凭据保存失败：" + (e.message || e));
  }
  $done({});
} else {
  const auth = $persistentStore.read(KEY_AUTH) || "";
  const ua = $persistentStore.read(KEY_UA) ||
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 NIOAppCN/6.11.1";

  if (!auth) {
    $notification.post(NAME, "缺少登录凭据", "请先启用「凭据捕获」，打开蔚来 App 福利中心后再关闭捕获开关。");
    $done();
  } else {
    function fail(e) {
      console.log(NAME + " 执行失败：" + (e.message || e));
      $notification.post(NAME, "执行失败", String(e.message || e));
      $done();
    }
    const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    request("/n/c/csd-config/config?key=nio-community-h5.nio-community-h5.new-checkin-activity&biz_code=nio-h5-cn",
      "GET", undefined, auth, ua, false, function (error, config) {
      if (error) return fail(error);
      if (!isOK(config)) return fail(new Error(errText(config)));
      const configData = typeof config.data === "string" ? parseJSON(config.data) : (config.data || {});
      const mocId = configData.common && configData.common.moc_id;
      if (!mocId) return fail(new Error("未获取到签到活动 ID"));

      request("/n/c/award/v2/checkin", "POST", { event: "checkin" }, auth, ua, false, function (error, sign) {
        if (error) return fail(error);
        if (!isOK(sign)) return fail(new Error("每日签到失败：" + errText(sign)));
        const signData = sign.data || {};
        const lines = ["每日签到：" + (signData.checked_in ? "成功" : "已签到")];
        if (signData.continuous_checkin_days !== undefined) {
          lines.push("连续签到 " + signData.continuous_checkin_days + " 天，累计 " + (signData.accumulate_days || 0) + " 天");
        }

        request("/n/a/csd-page/recommendation/detail/area", "POST", {
          area_code: "common_surprise_mall_recommend",
          num: 4,
          public_features: {}
        }, auth, ua, false, function (error, recommend) {
          if (error) return fail(error);
          if (!isOK(recommend)) return fail(new Error("惊喜商城商品获取失败：" + errText(recommend)));
          const feeds = recommend.data && Array.isArray(recommend.data.feed_list) ? recommend.data.feed_list : [];
          const product = feeds.map(x => x.feed_detail || {}).find(x => x.spu_code);
          if (!product) return fail(new Error("惊喜商城暂未返回可浏览商品"));

          const now = Math.floor(Date.now() / 1000);
          request("/c/award_cn/checkin", "POST", {
            event: "life_view",
            report_time: String(now),
            resource_id: String(product.spu_code)
          }, auth, ua, true, function (error, view) {
            if (error) return fail(error);
            if (!isOK(view) || !view.data || view.data.checked_in !== true) {
              return fail(new Error("商城浏览任务失败：" + errText(view)));
            }
            const stats = view.data.stats || {};
            lines.push("惊喜商城：浏览成功（" + (product.product_name || product.spu_code) + "）");
            if (stats.continuous_days !== undefined) {
              lines.push("商城任务：连续 " + stats.continuous_days + " 天，累计 " + (stats.accumulate_days || 0) + " 天");
            }

            request("/n/a/gameplay/v1/moc/checkin_activity/card/ack", "POST",
              { date_str: date }, auth, ua, false, function (ackError) {
              if (ackError) console.log(NAME + " 日签卡确认跳过：" + (ackError.message || ackError));
              $notification.post(NAME, "任务完成", lines.join("\n"));
              $done();
            });
          });
        });
      });
    });
  }
}