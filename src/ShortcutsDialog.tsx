import { Dialog } from './ui'

const groups = [
  {
    title: '导航与窗口',
    items: [
      ['切换工作区', '⌘O'],
      ['快速打开文件', '⌘⇧O / ⌘P'],
      ['命令面板', '⌘⇧P'],
      ['全文搜索笔记库', '⌘⇧F'],
      ['关闭当前标签页', '⌘W'],
      ['后退 / 前进', '⌘[ / ⌘]'],
      ['显示 / 隐藏侧栏', '⌘⇧L'],
      ['进入 / 退出专注模式', '⌘⇧J'],
    ],
  },
  {
    title: '文件与视图',
    items: [
      ['新建文件（选择格式）', '⌘N'],
      ['一键新建未命名笔记', '⌘⇧N'],
      ['立即保存', '⌘S'],
      ['文内查找 / 替换', '⌘F / ⌘R'],
      ['放大 / 缩小内容', '⌘+ / ⌘−'],
      ['恢复默认缩放', '⌘0'],
    ],
  },
  {
    title: 'Markdown 编辑',
    items: [
      ['可视 / 源码切换', '⌘/'],
      ['一至六级标题', '⌘1 – ⌘6'],
      ['加粗 / 斜体 / 下划线', '⌘B / ⌘I / ⌘U'],
      ['插入链接', '⌘K'],
      ['插入表格', '⌘⌥T'],
      ['代码块 / 引用', '⌘⌥C / ⌘⌥Q'],
      ['无序 / 有序列表', '⌘⌥U / ⌘⌥O'],
    ],
  },
]

export default function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="快捷键速查" onClose={onClose}>
      <div className="shortcuts-grid">
        {groups.map(group => (
          <section className="shortcut-group" key={group.title}>
            <h3>{group.title}</h3>
            {group.items.map(([label, keys]) => (
              <div className="shortcut-row" key={label}>
                <span>{label}</span>
                <kbd>{keys}</kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
      <div className="dialog-actions">
        <button type="button" className="primary" onClick={onClose}>知道了</button>
      </div>
    </Dialog>
  )
}
