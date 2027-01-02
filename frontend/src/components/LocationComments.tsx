import { useEffect, useRef, useState } from 'react';
import { MessageCircle, Plus, X, Edit3, Trash2, User, Clock } from 'lucide-react';
import { format } from 'date-fns';
import type { Comment } from '../lib/comments';
import { useCityStore } from '../store/cityStore';

interface LocationCommentsProps {
  locationId: string;
  locationName: string;
  onClose: () => void;
}

const NONE: Comment[] = [];

const commentTypes = [
  { value: 'note', label: 'Note', color: 'blue' },
  { value: 'issue', label: 'Issue', color: 'red' },
  { value: 'suggestion', label: 'Suggestion', color: 'green' }
];

export function LocationComments({ locationId, locationName, onClose }: LocationCommentsProps) {
  const comments = useCityStore(s => s.comments[locationId]) ?? NONE;
  const setComments = useCityStore(s => s.setComments);
  const [problem, setProblem] = useState<string | null>(null);
  const [newComment, setNewComment] = useState('');
  const [newCommentType, setNewCommentType] = useState<Comment['type']>('note');
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');

  // The browser's own modal: it holds the focus, dims the page and closes on Escape.
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal?.(); }, []);

  const saveComments = async (updated: Comment[]) => {
    try {
      await setComments(locationId, updated);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : '');
      return false;
    }
    setProblem(null);
    return true;
  };

  const addComment = async () => {
    if (!newComment.trim()) return;

    const comment: Comment = {
      id: Date.now().toString(),
      author: 'You',
      content: newComment.trim(),
      timestamp: new Date().toISOString(),
      type: newCommentType
    };

    const updatedComments = [...comments, comment];
    if (await saveComments(updatedComments)) setNewComment('');
  };

  const deleteComment = (commentId: string) => {
    const updatedComments = comments.filter(c => c.id !== commentId);
    void saveComments(updatedComments);
  };

  const startEdit = (comment: Comment) => {
    setEditingComment(comment.id);
    setEditContent(comment.content);
  };

  const saveEdit = async () => {
    if (!editContent.trim() || !editingComment) return;

    const updatedComments = comments.map(c => 
      c.id === editingComment 
        ? { ...c, content: editContent.trim() }
        : c
    );
    if (await saveComments(updatedComments)) cancelEdit();
  };

  const cancelEdit = () => {
    setEditingComment(null);
    setEditContent('');
  };

  const getTypeColor = (type: Comment['type']) => {
    switch (type) {
      case 'issue': return 'text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/30';
      case 'suggestion': return 'text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/30';
      default: return 'text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-900/30';
    }
  };

  return (
    // Escape and the close button do what clicking outside does.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={dialog}
      aria-labelledby="comments-title"
      onCancel={e => { e.preventDefault(); onClose(); }}
      // A click on the dimmed page, not one that started inside.
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
      className="w-full max-w-2xl rounded-xl border border-slate-200 bg-[var(--sheet)] p-0 text-[var(--ink)] backdrop:bg-slate-950/55 dark:border-slate-700"
    >
      <div className="flex max-h-[80vh] flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-3">
            <MessageCircle className="h-6 w-6 text-sky-500" />
            <div>
              <h2 id="comments-title" className="text-xl font-semibold text-slate-900 dark:text-white">Comments</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">{locationName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comments"
            className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
          >
            <X className="h-5 w-5 text-slate-500 dark:text-slate-400" />
          </button>
        </div>

        {/* Comments List */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {comments.length === 0 ? (
            <div className="text-center py-8">
              <MessageCircle className="h-12 w-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <p className="text-slate-500 dark:text-slate-400">No comments yet</p>
              <p className="text-sm text-slate-500 dark:text-slate-400">Add the first comment below</p>
            </div>
          ) : (
            comments.map((comment) => (
              <div key={comment.id} className="bg-slate-50 dark:bg-slate-700/50 rounded-lg p-4">
                <div className="flex items-start justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <User className="h-4 w-4 text-slate-400 dark:text-slate-500" />
                    <span className="text-sm font-medium text-slate-900 dark:text-white">
                      {comment.author}
                    </span>
                    <span className={`px-2 py-1 text-xs rounded-full ${getTypeColor(comment.type)}`}>
                      {commentTypes.find(t => t.value === comment.type)?.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => startEdit(comment)}
                      className="p-1 hover:bg-slate-200 dark:hover:bg-slate-600 rounded transition-colors"
                      aria-label="Edit comment"
                      title="Edit comment"
                    >
                      <Edit3 className="h-3 w-3 text-slate-400 dark:text-slate-500" />
                    </button>
                    <button
                      onClick={() => deleteComment(comment.id)}
                      className="p-1 hover:bg-slate-200 dark:hover:bg-slate-600 rounded transition-colors"
                      aria-label="Delete comment"
                      title="Delete comment"
                    >
                      <Trash2 className="h-3 w-3 text-slate-400 dark:text-slate-500" />
                    </button>
                  </div>
                </div>
                
                {editingComment === comment.id ? (
                  <div className="space-y-2">
                    <textarea
                      value={editContent}
                      aria-label="Edit comment text"
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full p-2 border border-slate-300 dark:border-slate-600 rounded-md bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm resize-none"
                      rows={3}
                      autoFocus
                    />
                    <div className="flex gap-2">
                      <button
                        onClick={() => void saveEdit()}
                        className="px-3 py-1 bg-sky-600 text-white text-xs rounded hover:bg-sky-700 transition-colors"
                      >
                        Save
                      </button>
                      <button
                        onClick={cancelEdit}
                        className="px-3 py-1 bg-slate-300 dark:bg-slate-600 text-slate-700 dark:text-slate-300 text-xs rounded hover:bg-slate-400 dark:hover:bg-slate-500 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="text-slate-700 dark:text-slate-300 text-sm mb-2">{comment.content}</p>
                    <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                      <Clock className="h-3 w-3" />
                      {format(new Date(comment.timestamp), 'MMM d, yyyy \'at\' h:mm a')}
                    </div>
                  </>
                )}
              </div>
            ))
          )}
        </div>

        {/* Add Comment Form */}
        <div className="border-t border-slate-200 dark:border-slate-700 p-6">
          <div className="space-y-3">
            {problem !== null && (
              <p role="alert" className="text-sm text-rose-700 dark:text-rose-400">
                That was not saved. {problem}
              </p>
            )}
            <div className="flex gap-2" role="group" aria-label="Kind of comment">
              {commentTypes.map((type) => (
                <button
                  key={type.value}
                  type="button"
                  aria-pressed={newCommentType === type.value}
                  onClick={() => setNewCommentType(type.value as Comment['type'])}
                  className={`px-3 py-1 text-xs rounded-full transition-colors ${
                    newCommentType === type.value
                      ? getTypeColor(type.value)
                      : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600'
                  }`}
                >
                  {type.label}
                </button>
              ))}
            </div>
            
            <div className="flex gap-2">
              <textarea
                value={newComment}
                onChange={(e) => setNewComment(e.target.value)}
                aria-label="New comment"
                placeholder="Add a comment..."
                className="flex-1 p-3 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 resize-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500"
                rows={3}
              />
              <button
                onClick={() => void addComment()}
                disabled={!newComment.trim()}
                className="px-4 py-2 bg-sky-600 text-white rounded-lg hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
              >
                <Plus className="h-4 w-4" />
                Add
              </button>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}