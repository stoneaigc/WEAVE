/**
 * 自动发布通道注册表 —— 现在全是「未开通」，这是刻意留的口子。
 *
 * 为什么先把骨架立起来？
 * 各平台发布接口的开放程度差异极大（公众号个人订阅号无接口、小红书/抖音/视频号
 * 均需企业资质或官方合作）。等真要接的时候，如果发布逻辑散落在前端各处，
 * 就得回头改 UI。这里统一成「一个平台一个 publisher，统一签名」，
 * 到时候只需要在下面补一个实现 + 把 status 改成 supported，
 * 前端按钮会自动出现，不用改任何页面代码。
 *
 * publisher 契约（新增平台照抄这个形状即可）：
 *   {
 *     status: 'supported' | 'planned' | 'blocked',
 *     note:   '给用户在 UI 上看的一句话说明',
 *     blocker: 'blocked 时写清卡在哪（资质/接口/合规）',
 *     publish: async ({ draft, version, account }) => ({ url, remoteId })
 *   }
 *
 * publish 抛错即视为发布失败，前端直接展示 message，不需要额外错误码约定。
 */

const PLANNED = (note) => ({ status: 'planned', note, publish: null })

export const PUBLISHERS = {
  wechat: {
    ...PLANNED('公众号：个人订阅号无接口权限，群发需认证服务号，走草稿箱接口需认证'),
    todo: [
      '认证服务号后可用 /cgi-bin/draft/add 写入草稿箱',
      '素材需先上传获取 media_id（图文内图片不能是外链）'
    ]
  },
  xiaohongshu: {
    ...PLANNED('小红书：无开放发布 API，官方仅对企业号提供合作通道'),
    todo: ['企业号 + 官方开放平台申请', '笔记正文有敏感词与图片规范校验']
  },
  douyin: {
    ...PLANNED('抖音：视频发布需开放平台能力，图文发布仅限合作方'),
    todo: ['开放平台申请 video.create 权限', '需处理视频上传与封面']
  },
  channels: {
    ...PLANNED('视频号：接口仅对企业微信/服务商开放，个人号无通路'),
    todo: ['需企业主体 + 服务商资质', '素材走永久素材接口']
  },
  zhihu: {
    ...PLANNED('知乎：无官方发布 API，历史开放接口已下线'),
    blocker: '官方接口已下线，仅剩模拟浏览器路径，不做'
  },
  weibo: {
    ...PLANNED('微博：开放平台 status 更新接口仍在，需应用审核'),
    todo: ['开放平台应用审核通过后可用 statuses/share', '字数限制 140，需先截断']
  },
  toutiao: {
    ...PLANNED('今日头条：自媒体平台无公开发布 API'),
    blocker: '无开放接口，不做'
  }
}

/** 供 /api/drafts/platforms 下发，前端据此决定按钮是否出现 */
export function publishInfo(key) {
  const p = PUBLISHERS[key]
  if (!p) return { status: 'planned', note: '该平台尚未登记发布通道' }
  return { status: p.status, note: p.note, blocker: p.blocker, todo: p.todo }
}

/**
 * 唯一发布入口。目前所有平台都会走到「未开通」分支。
 * 返回 501 而不是 500 —— 这是「能力未就绪」，不是服务故障，
 * 前端拿到后按提示文案展示，不该报红。
 */
export async function publish({ platform, draft, version }) {
  const p = PUBLISHERS[platform]
  if (!p || !p.publish) {
    const err = new Error(
      p?.blocker
        ? `${p.note}。${p.blocker}`
        : `${p?.note || '该平台'}：自动发布通道暂未开通，当前走「复制 + 手动发布」`
    )
    err.status = 501
    throw err
  }
  return p.publish({ draft, version })
}
