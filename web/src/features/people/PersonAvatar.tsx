import { usePersonCard } from "../../app/directory.ts";
import { Avatar } from "../../ui/Avatar.tsx";

type PersonAvatarProps = {
  readonly id: string;
  readonly name: string;
  readonly size?: number;
  readonly className?: string;
  /** A picture URL already in hand (a member card); otherwise it is looked up. */
  readonly avatarUrl?: string | null;
  readonly showPresence?: boolean;
};

/** An account's avatar with its picture and live presence dot, wherever the account appears. */
export function PersonAvatar({ id, name, size = 36, className, avatarUrl = null, showPresence = true }: PersonAvatarProps) {
  const card = usePersonCard(id);
  return (
    <Avatar
      id={id}
      name={name}
      size={size}
      src={avatarUrl ?? card.avatarUrl}
      presence={showPresence ? card.presence : null}
      {...(className === undefined ? {} : { className })}
    />
  );
}
