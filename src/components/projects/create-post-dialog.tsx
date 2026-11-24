'use client';

import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { MarkdownEditor } from "@/components/markdown-editor";
import { SteemKeychain } from '@/lib/steem-keychain.client';
import { useToast } from '@/hooks/use-toast';
import { PlusCircle, Edit, RotateCw, ExternalLink, AlertCircle } from 'lucide-react';
import type { HydratedProject, User, Post } from '@/lib/types';
import { cn, formatSteemUrl } from '@/lib/utils';
import {
  createPostAction,
  updatePostAction,
  confirmSteemBroadcastAction,
  failSteemBroadcastAction,
} from '@/app/actions/post';
import { SteemLogo } from '@/components/steem-logo';

interface RetrySteemButtonProps {
  post: Post;
  projectName?: string;
  currentUser: User;
  onPostSaved?: (savedPost: Post) => void;
  className?: string;
}

export function RetrySteemButton({
  post,
  projectName,
  currentUser,
  onPostSaved,
  className,
}: RetrySteemButtonProps) {
  const { toast } = useToast();
  const [isRetrying, setIsRetrying] = useState(false);

  const handleRetry = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentUser.steemUsername || !currentUser.steemVerified) {
      toast({
        variant: 'destructive',
        title: 'Steem Account Required',
        description: 'Please link and verify your Steem account in Settings before broadcasting.',
      });
      return;
    }

    setIsRetrying(true);
    try {
      const cleanTags = (post.tags || [])
        .map(t => t.toLowerCase().replace(/[^a-z0-9]/g, ''))
        .filter(t => t.length > 0);

      const baseSlug = (projectName || 'project')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'project';

      const permlink =
        post.steemPermlink || `${baseSlug}-update-${Date.now().toString(36)}`;

      const jsonMetadata = JSON.stringify({
        tags: ['hive-111745', ...cleanTags],
        app: 'openforproduct/1.0',
        project_id: post.projectId,
        format: 'markdown',
      });

      const steemResult = await SteemKeychain.requestPost(
        currentUser.steemUsername,
        post.title,
        post.content,
        'hive-111745',
        '',
        jsonMetadata,
        permlink
      );

      if (steemResult.success) {
        await confirmSteemBroadcastAction(post.id, permlink);
        onPostSaved?.({
          ...post,
          steemStatus: 'confirmed',
          steemPermlink: permlink,
          steemAuthor: currentUser.steemUsername,
        });
        toast({
          title: 'Published to Steem!',
          description: 'Your update was successfully broadcasted to the Steem blockchain.',
        });
      } else {
        await failSteemBroadcastAction(post.id, permlink);
        onPostSaved?.({
          ...post,
          steemStatus: 'failed',
          steemPermlink: permlink,
          steemAuthor: currentUser.steemUsername,
        });
        toast({
          variant: 'destructive',
          title: 'Steem Broadcast Failed',
          description: steemResult.message || 'Steem broadcast failed. You can try again anytime.',
        });
      }
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'Steem Retry Error',
        description: error.message || 'An unexpected error occurred.',
      });
    } finally {
      setIsRetrying(false);
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={isRetrying}
      onClick={handleRetry}
      className={cn(
        'h-6 px-2 text-[10px] font-semibold gap-1 border-amber-300 text-amber-800 bg-amber-50/60 hover:bg-amber-100/70 dark:border-amber-700 dark:text-amber-300 dark:bg-amber-950/30 dark:hover:bg-amber-900/40',
        className
      )}
      title="Retry broadcasting this update to the Steem blockchain"
    >
      <RotateCw className={cn('h-2.5 w-2.5', isRetrying && 'animate-spin')} />
      <span>{isRetrying ? 'Retrying...' : 'Retry Steem'}</span>
    </Button>
  );
}

interface PostSteemStatusProps {
  post: Post;
  projectName?: string;
  currentUser?: User | null;
  canRetry?: boolean;
  onPostSaved?: (savedPost: Post) => void;
}

export function PostSteemStatus({
  post,
  projectName,
  currentUser,
  canRetry = false,
  onPostSaved,
}: PostSteemStatusProps) {
  if (post.status === 'draft') return null;

  if (post.steemStatus === 'confirmed' && post.steemAuthor && post.steemPermlink) {
    return (
      <Badge
        variant="outline"
        className="gap-1 py-0.5 px-1.5 border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-400"
        onClick={(e) => e.stopPropagation()}
      >
        <SteemLogo className="h-2.5 w-2.5" />
        <span className="text-[9px] font-bold uppercase tracking-wider">Broadcasted</span>
        <a
          href={formatSteemUrl(`@${post.steemAuthor}/${post.steemPermlink}`, currentUser?.steemPreferredDomain)}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-0.5 hover:text-blue-900 dark:hover:text-blue-200"
          title="View on Steem"
        >
          <ExternalLink className="h-2.5 w-2.5" />
        </a>
      </Badge>
    );
  }

  if (post.steemStatus === 'failed' || post.steemStatus === 'pending') {
    return (
      <div className="inline-flex items-center gap-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
        <Badge
          variant="outline"
          className="gap-1 py-0.5 px-1.5 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-400"
          title="Steem broadcast did not complete"
        >
          <AlertCircle className="h-2.5 w-2.5" />
          <span className="text-[9px] font-bold uppercase tracking-wider">Steem Unsent</span>
        </Badge>
        {canRetry && currentUser && (
          <RetrySteemButton
            post={post}
            projectName={projectName}
            currentUser={currentUser}
            onPostSaved={onPostSaved}
          />
        )}
      </div>
    );
  }

  return null;
}

interface CreatePostDialogProps {
  project: HydratedProject;
  currentUser: User;
  post?: Post;
  trigger?: React.ReactNode;
  onPostSaved?: (savedPost: Post) => void;
}

export function CreatePostDialog({ project, currentUser, post, trigger, onPostSaved }: CreatePostDialogProps) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [isPosting, setIsPosting] = useState(false);

  const isDraftState = !post || post.status === 'draft';
  const isPublishedPost = !!post && post.status !== 'draft';
  const isSteemConfirmed = isPublishedPost && post.steemStatus === 'confirmed';
  const isSteemFailedOrPending =
    isPublishedPost && (post.steemStatus === 'failed' || post.steemStatus === 'pending');

  const getInitialSteemChecked = () => {
    if (!currentUser.steemVerified) return false;
    if (!post) return true;
    if (post.status === 'draft') return post.steemStatus !== 'none';
    if (post.steemStatus === 'confirmed') return false; // Lead actively chooses "Update Steem post as well"
    if (post.steemStatus === 'failed' || post.steemStatus === 'pending') return true; // Default checked for retry
    return false; // Published without Steem originally
  };

  const [title, setTitle] = useState(post?.title ?? `Update: ${project.name}`);
  const [body, setBody] = useState(
    post?.content ??
      `I'm excited to share an update about **${project.name}** on Open for Product!\n\n${project.name}\n\n\n\n\n\n${project.tagline}`
  );
  const [tags, setTags] = useState(post?.tags ? post.tags.join(' ') : 'openforproduct development');
  const [broadcastToSteem, setBroadcastToSteem] = useState<boolean>(getInitialSteemChecked);

  useEffect(() => {
    if (open) {
      setTitle(post?.title ?? `Update: ${project.name}`);
      setBody(
        post?.content ??
          `I'm excited to share an update about **${project.name}** on Open for Product!\n\n${project.name}\n\n\n\n\n\n${project.tagline}`
      );
      setTags(post?.tags ? post.tags.join(' ') : 'openforproduct development');
      setBroadcastToSteem(getInitialSteemChecked());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, post, project, currentUser]);

  const getSteemCheckboxLabel = () => {
    if (isDraftState) {
      return 'Broadcast to Steem Blockchain on Publish';
    }
    if (isSteemConfirmed) {
      return 'Update Steem post as well';
    }
    if (isSteemFailedOrPending) {
      return 'Retry publishing to Steem Blockchain';
    }
    return 'Publish to Steem Blockchain';
  };

  const getSteemCheckboxHelper = () => {
    if (isDraftState) return null;
    if (isSteemConfirmed) {
      return 'This update is already live on Steem. Check this box to propagate your edits to the Steem blockchain.';
    }
    if (isSteemFailedOrPending) {
      return 'The previous Steem broadcast did not complete. Keep checked to publish this update to Steem now.';
    }
    return 'This update has not been published to Steem yet. Check this box to broadcast it now.';
  };

  const handlePost = async (status: 'draft' | 'published') => {
    setIsPosting(true);
    try {
      const cleanTags = tags
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .split(/\s+/)
        .filter(t => t.length > 0);

      const shouldBroadcastNow =
        status === 'published' && broadcastToSteem && !!currentUser.steemVerified;

      const baseSlug =
        project.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'project';

      // Reuse existing steemPermlink if available so edits update the existing Steem post in-place
      const permlink = shouldBroadcastNow
        ? (post?.steemPermlink || `${baseSlug}-update-${Date.now().toString(36)}`)
        : post?.steemPermlink;

      let result;
      if (post) {
        result = await updatePostAction(post.id, {
          title,
          content: body,
          tags: cleanTags,
          status,
          broadcastToSteem: status === 'draft' ? broadcastToSteem : shouldBroadcastNow,
          steemPermlink: permlink,
        });
      } else {
        result = await createPostAction({
          projectId: project.id,
          title,
          content: body,
          tags: cleanTags,
          status,
          broadcastToSteem: status === 'draft' ? broadcastToSteem : shouldBroadcastNow,
          steemPermlink: permlink,
        });
      }

      if (result.error) throw new Error(result.error);

      const activePostId = post ? post.id : (result.postId || `temp-${Date.now()}`);
      const isEditingPublished = post?.status === 'published' && status === 'published';

      const nextSteemStatus: Post['steemStatus'] =
        status === 'draft'
          ? (broadcastToSteem ? 'pending' : 'none')
          : shouldBroadcastNow
            ? 'pending'
            : (post?.status === 'draft' ? 'none' : (post?.steemStatus ?? 'none'));

      const savedPost: Post = {
        ...(post ?? {}),
        id: activePostId,
        projectId: project.id,
        userId: post?.userId ?? currentUser.id,
        title,
        content: body,
        tags: cleanTags,
        status,
        steemStatus: nextSteemStatus,
        steemPermlink: permlink ?? post?.steemPermlink,
        steemAuthor: shouldBroadcastNow ? currentUser.steemUsername : post?.steemAuthor,
        createdAt: post?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...(isEditingPublished ? { editedAt: new Date().toISOString() } : {}),
      };

      onPostSaved?.(savedPost);

      if (shouldBroadcastNow && permlink) {
        if (!currentUser.steemUsername) {
          await failSteemBroadcastAction(activePostId, permlink);
          onPostSaved?.({ ...savedPost, steemStatus: 'failed' });
          toast({
            variant: 'destructive',
            title: 'Steem Broadcast Failed',
            description: 'Steem username not linked. Your post was saved to Open for Product and can be retried later.',
          });
        } else {
          const jsonMetadata = JSON.stringify({
            tags: ['hive-111745', ...cleanTags],
            app: 'openforproduct/1.0',
            project_id: project.id,
            format: 'markdown',
          });

          const steemResult = await SteemKeychain.requestPost(
            currentUser.steemUsername,
            title,
            body,
            'hive-111745',
            '',
            jsonMetadata,
            permlink
          );

          if (steemResult.success) {
            await confirmSteemBroadcastAction(activePostId, permlink);
            onPostSaved?.({
              ...savedPost,
              steemStatus: 'confirmed',
              steemPermlink: permlink,
              steemAuthor: currentUser.steemUsername,
            });
            toast({
              title: isSteemConfirmed ? 'Updated on OfP & Steem!' : 'Published to OfP & Steem!',
              description: isSteemConfirmed
                ? 'Your changes were saved and propagated to the Steem blockchain.'
                : 'Your update was successfully saved and broadcasted to the blockchain.',
            });
          } else {
            await failSteemBroadcastAction(activePostId, permlink);
            onPostSaved?.({
              ...savedPost,
              steemStatus: 'failed',
              steemPermlink: permlink,
              steemAuthor: currentUser.steemUsername,
            });
            toast({
              variant: 'destructive',
              title: 'Steem Broadcast Failed',
              description: `${steemResult.message || 'Steem broadcast failed.'} Your post was saved to Open for Product — you can retry the Steem broadcast anytime.`,
            });
          }
        }
      } else {
        toast({
          title: status === 'draft' ? 'Draft Saved' : (post ? 'Post Updated' : 'Post Created'),
          description:
            status === 'draft'
              ? 'Your draft has been saved successfully.'
              : 'Your project update has been shared.',
        });
      }

      setOpen(false);

      if (!post) {
        setTitle(`Update: ${project.name}`);
        setBody(
          `I'm excited to share an update about **${project.name}** on Open for Product!\n\n${project.name}\n\n\n\n\n\n${project.tagline}`
        );
      }
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'Operation Failed',
        description: error.message,
      });
    } finally {
      setIsPosting(false);
    }
  };

  const helperText = getSteemCheckboxHelper();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger || (
          <Button variant="outline" className="gap-2">
            <PlusCircle className="h-4 w-4" />
            Create Post
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        className="max-w-4xl max-h-[90vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>
            {post ? (post.status === 'draft' ? 'Edit Draft' : 'Edit Post') : 'Create Project Update'}
          </DialogTitle>
          <DialogDescription>
            Share progress, news, or questions about <strong>{project.name}</strong>.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 py-4 pr-2">
          <div className="space-y-2">
            <Label htmlFor="title">Post Title</Label>
            <Input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter a catchy title"
            />
          </div>

          <div className="space-y-2">
            <Label>Content (Markdown)</Label>
            <MarkdownEditor
              value={body}
              onChange={setBody}
              steemFlavor={broadcastToSteem}
              className="min-h-[300px]"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="tags">Tags (space separated)</Label>
            <Input
              id="tags"
              value={tags}
              onChange={(e) => setTags(e.target.value.toLowerCase().replace(/[^a-z\s]/g, ''))}
              placeholder="e.g. development product community"
            />
          </div>

          {currentUser.steemVerified && (
            <div className="space-y-1.5 pt-3 border-t">
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="steem-broadcast"
                  checked={broadcastToSteem}
                  onCheckedChange={(checked) => setBroadcastToSteem(!!checked)}
                />
                <Label htmlFor="steem-broadcast" className="flex items-center gap-2 cursor-pointer font-medium">
                  <SteemLogo className="h-4 w-4 text-[#3c4fe0]" />
                  {getSteemCheckboxLabel()}
                </Label>
              </div>
              {helperText && (
                <p className="text-xs text-muted-foreground pl-6">
                  {helperText}
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="border-t pt-4 gap-2 sm:gap-0">
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          {isDraftState ? (
            <>
              <Button
                variant="outline"
                onClick={() => handlePost('draft')}
                disabled={isPosting || !title || !body}
              >
                {isPosting ? 'Saving...' : 'Save Draft'}
              </Button>
              <Button
                onClick={() => handlePost('published')}
                disabled={isPosting || !title || !body}
                className="gap-2"
              >
                {isPosting ? 'Publishing...' : 'Publish Update'}
              </Button>
            </>
          ) : (
            <Button
              onClick={() => handlePost('published')}
              disabled={isPosting || !title || !body}
            >
              {isPosting ? 'Updating...' : 'Update Post'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
