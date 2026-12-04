import Head from 'expo-router/head';

import { ClarityChatRuntime } from '@/components/chat/clarity-chat-runtime';
import { ChatPageContent } from '@/components/chat-page-content';
import { useChatConversation } from '@/hooks/useChatConversation';

/** Clarity's home: a new search, whose first turn creates the conversation. */
function NewSearch() {
  const {
    messages,
    isLoading,
    scrollViewRef,
    createNewConversation,
    editMessage,
    clearConversation,
  } = useChatConversation();

  return (
    <ChatPageContent
      messages={messages}
      scrollViewRef={scrollViewRef}
      isLoading={isLoading}
      onSubmit={createNewConversation}
      onSuggestionPress={createNewConversation}
      onEditMessage={editMessage}
      onClear={clearConversation}
    />
  );
}

const SearchPage = () => (
  <>
    {/* The rest of the head, and the words a crawler reads, are `worker/pages.js`. */}
    <Head>
      <title>Clarity | AI Search by Oxy</title>
    </Head>
    <ClarityChatRuntime>
      <NewSearch />
    </ClarityChatRuntime>
  </>
);

export default SearchPage;
