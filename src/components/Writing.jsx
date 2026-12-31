import { Link } from 'react-router-dom';
import { excerpt, formatDate, readingMinutes } from '../lib/posts';
import { usePublishedPosts } from '../lib/usePosts';
import Section from './Section';

const Writing = () => {
  const posts = usePublishedPosts();
  return (
    <Section id="writing" title="Writing">
      {posts.length === 0 ? (
        <div className="max-w-[40rem]">
          <p className="prose-serif">
            Long-form notes on what I'm building and reading: kernels, low-bit inference, causal inference, and
            what goes on inside trained networks. I keep notes while I build, and the ones that hold up will end up
            here as proper write-ups.
          </p>
          <p className="meta mt-4">
            No posts yet. <Link to="/subscribe" className="link">Subscribe with RSS</Link> to get them when they land.
          </p>
        </div>
      ) : (
        <ul className="max-w-[52rem] border-t border-border">
          {posts.map((post) => (
            <li key={post.id} className="border-b border-border">
              <Link to={`/blog/${post.slug}`} className="group flex flex-col gap-4 py-6 sm:flex-row sm:items-start sm:justify-between sm:gap-7">
                <div className="order-2 min-w-0 flex-1 sm:order-1">
                  <span className="meta block">
                    {formatDate(post.date)}. {readingMinutes(post.html)} min read
                    {post.tags?.length ? `. ${post.tags.join(', ')}` : ''}
                  </span>
                  <span className="mt-1.5 block font-serif text-[1.5rem] leading-snug text-text-primary group-hover:text-accent">
                    {post.title || 'Untitled'}
                  </span>
                  {post.subtitle && (
                    <span className="mt-1 block font-serif text-[1.0625rem] italic text-text-secondary">{post.subtitle}</span>
                  )}
                  <span className="mt-2 block text-[0.9375rem] leading-relaxed text-text-secondary">{excerpt(post)}</span>
                </div>
                {post.cover?.src && (
                  <div className="order-1 w-full shrink-0 overflow-hidden rounded-[3px] border border-border sm:order-2 sm:mt-1 sm:w-52 md:w-60">
                    <img
                      src={post.cover.src}
                      alt={post.cover.alt || ''}
                      loading="lazy"
                      className="aspect-[16/9] w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  </div>
                )}
              </Link>
            </li>
          ))}
          <li className="pt-4">
            <Link to="/subscribe" className="link meta">Subscribe with RSS</Link>
          </li>
        </ul>
      )}
    </Section>
  );
};

export default Writing;
