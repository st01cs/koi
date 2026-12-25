import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
export default function SafeMarkdown({ text }: { text: string }) {
  return (
    <div className="vc-md" data-testid="content-markdown">
      <Markdown
        skipHtml
        remarkPlugins={[gfm]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          code: ({ children }) => (
            <code>
              {typeof children === 'string'
                ? children
                    .split(
                      /(\b(?:const|let|function|return|class|import|from|true|false|null|def|if|else|for|in|async|await)\b)/g,
                    )
                    .map((token, i) => (i % 2 ? <b key={`${token}-${i}`}>{token}</b> : token))
                : children}
            </code>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
