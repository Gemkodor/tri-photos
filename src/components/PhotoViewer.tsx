import { Image } from 'expo-image';
import React, { useRef, useState } from 'react';
import {
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  useWindowDimensions,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatBytes } from '../lib/format';
import type { HashedPhoto } from '../lib/perceptualHash';
import { colors } from '../theme';

type Props = {
  photos: HashedPhoto[];
  initialIndex: number;
  selected: Set<string>;
  onToggleSelect: (uri: string) => void;
  onClose: () => void;
  /** Whether this photo set is a group with a star/reviewed concept, or a
   *  flat, unrelated list (e.g. all blurry photos) where those don't apply. */
  showGroupControls: boolean;
  groupLabel: string;
  starReason: string;
  blurryUris: Set<string>;
  isGroupReviewed: boolean;
  onMarkGroupReviewed: () => void;
  hasPrevGroup: boolean;
  hasNextGroup: boolean;
  onPrevGroup: () => void;
  onNextGroup: () => void;
  /** "decide"/"later"/"moments" only: when given, the three-way keep/later/trash
   *  row is shown here instead of the plain "jeter" toggle, so the same
   *  marking used in the grid is also available full-screen. */
  laterUris?: Set<string>;
  /** Photos explicitly marked ❤️ - see photoStatus() below for why this is separate from "untouched". */
  keptUris?: Set<string>;
  onSetPhotoStatus?: (uri: string, status: 'keep' | 'later' | 'trash' | 'undecided') => void;
  /** ♥ favorite (also pre-ticks the photo for the album) - shown as a small heart in the top bar when given. */
  favoriteUris?: Set<string>;
  onToggleFavorite?: (uri: string) => void;
  /** "later" step has no use for re-marking "later" - only keep/trash apply there. */
  showLaterOption?: boolean;
  /** "album"/"quality" only: when given, a "add to album" toggle is shown
   *  here instead of the plain "jeter" toggle - jeter doesn't belong on this
   *  screen at all (Flavie: it's about picking photos to copy, not trashing
   *  them). Takes priority over onSetPhotoStatus, though the two are never
   *  both given in practice. */
  albumUris?: Set<string>;
  onToggleAlbum?: (uri: string) => void;
  /** Secondary "déplacer"/"copier vers un dossier" action - same idea as onToggleAlbum, takes priority over it. */
  secondaryActionUris?: Set<string>;
  onToggleSecondaryAction?: (uri: string) => void;
  secondaryActionKind?: 'move' | 'copy';
};

/**
 * This is shown inside a react-native `Modal`, which opens its own native
 * window on Android - the app's own top-level SafeAreaProvider (in App.tsx)
 * measures the *main* window, so its insets don't reliably apply here. A
 * SafeAreaProvider scoped to this window is needed for useSafeAreaInsets to
 * return real numbers instead of zeroes, which is what was leaving the
 * close button and group arrows sitting under the phone's status bar/clock
 * with barely any room to tap them (confirmed by Flavie: they "répondent
 * mal" there).
 */
export default function PhotoViewer(props: Props) {
  return (
    <SafeAreaProvider>
      <PhotoViewerContent {...props} />
    </SafeAreaProvider>
  );
}

function PhotoViewerContent({
  photos,
  initialIndex,
  selected,
  onToggleSelect,
  onClose,
  showGroupControls,
  groupLabel,
  starReason,
  blurryUris,
  isGroupReviewed,
  onMarkGroupReviewed,
  hasPrevGroup,
  hasNextGroup,
  onPrevGroup,
  onNextGroup,
  laterUris,
  keptUris,
  onSetPhotoStatus,
  showLaterOption = true,
  favoriteUris,
  onToggleFavorite,
  albumUris,
  onToggleAlbum,
  secondaryActionUris,
  onToggleSecondaryAction,
  secondaryActionKind = 'move',
}: Props) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<FlatList<HashedPhoto>>(null);
  const start = Math.max(0, Math.min(initialIndex, photos.length - 1));
  const [index, setIndex] = useState(start);

  function handleScrollEnd(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const page = Math.round(event.nativeEvent.contentOffset.x / width);
    setIndex(Math.min(photos.length - 1, Math.max(0, page)));
  }

  function goTo(nextIndex: number) {
    if (nextIndex < 0 || nextIndex >= photos.length) return;
    scrollRef.current?.scrollToIndex({ index: nextIndex, animated: true });
    setIndex(nextIndex);
  }

  const photo = photos[index];
  const isSelected = selected.has(photo.uri);
  const isBlurry = blurryUris.has(photo.uri);
  const isInAlbum = albumUris?.has(photo.uri) ?? false;
  const isMarkedForSecondaryAction = secondaryActionUris?.has(photo.uri) ?? false;
  // "keep" only ever comes from an explicit ❤️ tap (keptUris) - an
  // untouched photo is "undecided", not "keep" (see ResultsScreen's
  // photoStatus, which this mirrors) - so the ❤️ button doesn't look
  // pre-activated on every photo nobody has looked at yet.
  const status: 'keep' | 'later' | 'trash' | 'undecided' = isSelected
    ? 'trash'
    : laterUris?.has(photo.uri)
      ? 'later'
      : keptUris?.has(photo.uri)
        ? 'keep'
        : 'undecided';

  return (
    <View style={styles.container}>
      <View style={[styles.topBar, { paddingTop: Math.max(12, insets.top + 8) }]}>
        <Pressable onPress={onClose} hitSlop={12} style={styles.closeButton}>
          <Text style={styles.closeButtonText}>✕</Text>
        </Pressable>
        {showGroupControls ? (
          <>
            <View style={styles.groupNavRow}>
              <Pressable onPress={onPrevGroup} disabled={!hasPrevGroup} hitSlop={10}>
                <Text
                  style={[styles.groupNavArrow, !hasPrevGroup && styles.navButtonTextDisabled]}
                >
                  ‹
                </Text>
              </Pressable>
              <Text style={styles.groupLabelText} numberOfLines={1}>{groupLabel}</Text>
              <Pressable onPress={onNextGroup} disabled={!hasNextGroup} hitSlop={10}>
                <Text
                  style={[styles.groupNavArrow, !hasNextGroup && styles.navButtonTextDisabled]}
                >
                  ›
                </Text>
              </Pressable>
            </View>
            {onToggleFavorite ? (
              <Pressable
                onPress={() => onToggleFavorite(photo.uri)}
                hitSlop={12}
                style={styles.favoriteButton}
              >
                <Text
                  style={[
                    styles.favoriteButtonText,
                    favoriteUris?.has(photo.uri) && styles.favoriteButtonTextOn,
                  ]}
                >
                  {favoriteUris?.has(photo.uri) ? '♥' : '♡'}
                </Text>
              </Pressable>
            ) : (
              <View style={styles.closeButtonSpacer} />
            )}
          </>
        ) : (
          <>
            <Text style={styles.groupLabelText}>{groupLabel}</Text>
            {onToggleFavorite ? (
              <Pressable
                onPress={() => onToggleFavorite(photo.uri)}
                hitSlop={12}
                style={styles.favoriteButton}
              >
                <Text
                  style={[
                    styles.favoriteButtonText,
                    favoriteUris?.has(photo.uri) && styles.favoriteButtonTextOn,
                  ]}
                >
                  {favoriteUris?.has(photo.uri) ? '♥' : '♡'}
                </Text>
              </Pressable>
            ) : (
              <View style={styles.closeButtonSpacer} />
            )}
          </>
        )}
      </View>
      <Text style={styles.counter}>
        Photo {index + 1} / {photos.length}
      </Text>

      <FlatList
        key={width}
        ref={scrollRef}
        data={photos}
        keyExtractor={(p) => p.uri}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        initialScrollIndex={index}
        initialNumToRender={3}
        maxToRenderPerBatch={3}
        windowSize={5}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={handleScrollEnd}
        style={styles.pager}
        renderItem={({ item: p }) => (
          <View style={[styles.page, { width }]}>
            <Image
              source={{ uri: p.uri }}
              recyclingKey={p.uri}
              cachePolicy="memory-disk"
              style={styles.fullImage}
              contentFit="contain"
            />
          </View>
        )}
      />

      {photos.length > 1 && (
        <>
          <Pressable
            style={[styles.navButton, styles.navButtonLeft]}
            onPress={() => goTo(index - 1)}
            disabled={index === 0}
            hitSlop={8}
          >
            <Text style={[styles.navButtonText, index === 0 && styles.navButtonTextDisabled]}>‹</Text>
          </Pressable>
          <Pressable
            style={[styles.navButton, styles.navButtonRight]}
            onPress={() => goTo(index + 1)}
            disabled={index === photos.length - 1}
            hitSlop={8}
          >
            <Text
              style={[styles.navButtonText, index === photos.length - 1 && styles.navButtonTextDisabled]}
            >
              ›
            </Text>
          </Pressable>
        </>
      )}

      <View style={styles.infoPanel}>
        {!!starReason && index === 0 && <Text style={styles.starReason}>★ {starReason}</Text>}
        {isBlurry && <Text style={styles.blurReason}>
          {photo.facesFound ? '🌫 Un visage semble flou.' : '🌫 Cette photo semble floue.'}
        </Text>}
        {!!photo.folderPath && (
          <Text style={styles.folderPath} numberOfLines={2} ellipsizeMode="head">
            📁 {photo.folderPath}
          </Text>
        )}
        <Text style={styles.infoLine} numberOfLines={1}>
          {photo.name}
        </Text>
        <View style={styles.infoRow}>
          {photo.width && photo.height ? (
            <Text style={styles.infoDetail}>
              🖼 {photo.width} × {photo.height}
            </Text>
          ) : null}
          {photo.sizeBytes != null ? (
            <Text style={styles.infoDetail}>💾 {formatBytes(photo.sizeBytes)}</Text>
          ) : null}
          {(photo.faceCount !== undefined || photo.sharpness > 0) && (
            <Text style={styles.infoDetail}>
              {photo.facesFound
                ? (photo.faceCount ?? 1) > 1 ? 'Visage le moins net' : 'Visage'
                : 'Photo entière'} · {Math.round(photo.sharpness)}
            </Text>
          )}
        </View>
      </View>

      <View style={styles.bottomBar}>
        {onSetPhotoStatus ? (
          <View style={styles.viewerStatusRow}>
            <Pressable
              style={[styles.viewerStatusButton, status === 'keep' && styles.viewerStatusButtonActiveKeep]}
              onPress={() => onSetPhotoStatus(photo.uri, status === 'keep' ? 'undecided' : 'keep')}
            >
              <Text style={styles.viewerStatusButtonText}>✅ Garder</Text>
            </Pressable>
            {showLaterOption && (
              <Pressable
                style={[
                  styles.viewerStatusButton,
                  status === 'later' && styles.viewerStatusButtonActiveLater,
                ]}
                onPress={() => onSetPhotoStatus(photo.uri, status === 'later' ? 'undecided' : 'later')}
              >
                <Text style={styles.viewerStatusButtonText}>🕐 Plus tard</Text>
              </Pressable>
            )}
            <Pressable
              style={[
                styles.viewerStatusButton,
                status === 'trash' && styles.viewerStatusButtonActiveTrash,
              ]}
              // In the "plus tard" step (no "later" button), un-trashing goes back to
              // "later" rather than "undecided", which would drop it out of that list.
              onPress={() =>
                onSetPhotoStatus(
                  photo.uri,
                  status === 'trash' ? (showLaterOption ? 'undecided' : 'later') : 'trash'
                )
              }
            >
              <Text style={styles.viewerStatusButtonText}>🗑 Jeter</Text>
            </Pressable>
          </View>
        ) : onToggleSecondaryAction ? (
          <Pressable
            style={[styles.trashToggle, isMarkedForSecondaryAction && styles.albumToggleActive]}
            onPress={() => onToggleSecondaryAction(photo.uri)}
          >
            <Text style={styles.trashToggleText}>
              {secondaryActionKind === 'move'
                ? isMarkedForSecondaryAction
                  ? '📦 Sera déplacée (touche pour annuler)'
                  : '📦 Déplacer cette photo'
                : isMarkedForSecondaryAction
                  ? '📄 Sera copiée (touche pour annuler)'
                  : '📄 Copier cette photo'}
            </Text>
          </Pressable>
        ) : onToggleAlbum ? (
          <Pressable
            style={[styles.trashToggle, isInAlbum && styles.albumToggleActive]}
            onPress={() => onToggleAlbum(photo.uri)}
          >
            <Text style={styles.trashToggleText}>
              {isInAlbum ? '📁 Dans l’album (touche pour retirer)' : '📁 Ajouter à l’album'}
            </Text>
          </Pressable>
        ) : (
          <Pressable
            style={[styles.trashToggle, isSelected && styles.trashToggleActive]}
            onPress={() => onToggleSelect(photo.uri)}
          >
            <Text style={styles.trashToggleText}>
              {isSelected ? '🗑 Cette photo ira à la corbeille' : 'Jeter cette photo'}
            </Text>
          </Pressable>
        )}
        {showGroupControls && (
          <Pressable
            style={[styles.markReviewedButton, isGroupReviewed && styles.markReviewedButtonDone]}
            onPress={onMarkGroupReviewed}
            disabled={isGroupReviewed}
          >
            <Text style={styles.markReviewedButtonText}>
              {isGroupReviewed ? '✓ Groupe déjà marqué comme vu' : '✓ Marquer ce groupe comme vu'}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
  },
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeButtonText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '600',
  },
  favoriteButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  favoriteButtonText: {
    color: '#fff',
    fontSize: 22,
    marginTop: -2,
  },
  favoriteButtonTextOn: {
    color: '#FF5A6E',
  },
  closeButtonSpacer: {
    width: 36,
  },
  groupNavRow: {
    flexDirection: 'row',
    flexShrink: 1,
    alignItems: 'center',
  },
  groupNavArrow: {
    color: '#fff',
    fontSize: 22,
    fontWeight: '600',
    paddingHorizontal: 10,
  },
  groupLabelText: {
    flexShrink: 1,
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
    minWidth: 90,
    textAlign: 'center',
  },
  counter: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
    marginTop: 2,
  },
  pager: {
    flex: 1,
  },
  page: {
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  folderPath: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 4,
  },
  fullImage: {
    width: '100%',
    height: '100%',
  },
  navButton: {
    position: 'absolute',
    top: '45%',
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navButtonLeft: {
    left: 12,
  },
  navButtonRight: {
    right: 12,
  },
  navButtonText: {
    color: '#fff',
    fontSize: 24,
    fontWeight: '600',
  },
  navButtonTextDisabled: {
    opacity: 0.3,
  },
  infoPanel: {
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  starReason: {
    color: colors.badge,
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  blurReason: {
    color: '#B8B8C6',
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  infoLine: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 4,
  },
  infoRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  infoDetail: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 12,
    marginRight: 14,
    marginBottom: 2,
  },
  bottomBar: {
    padding: 16,
    paddingBottom: 28,
  },
  trashToggle: {
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  trashToggleActive: {
    backgroundColor: colors.danger,
    borderColor: colors.danger,
  },
  albumToggleActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  trashToggleText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  viewerStatusRow: {
    flexDirection: 'row',
  },
  viewerStatusButton: {
    flex: 1,
    marginHorizontal: 4,
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  viewerStatusButtonActiveKeep: {
    backgroundColor: 'rgba(47,174,96,0.35)',
    borderColor: colors.success,
  },
  viewerStatusButtonActiveLater: {
    backgroundColor: 'rgba(255,176,32,0.3)',
    borderColor: colors.badge,
  },
  viewerStatusButtonActiveTrash: {
    backgroundColor: colors.danger,
    borderColor: colors.danger,
  },
  viewerStatusButtonText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  markReviewedButton: {
    marginTop: 10,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  markReviewedButtonDone: {
    opacity: 0.5,
  },
  markReviewedButtonText: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: 14,
    fontWeight: '600',
  },
});
