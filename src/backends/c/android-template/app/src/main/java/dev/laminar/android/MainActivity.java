package dev.laminar.android;

import org.libsdl.app.SDLActivity;

/** Entry activity that lets SDLActivity load the Laminar host library and run SDL_main. */
public class MainActivity extends SDLActivity {
    @Override
    protected String getMainSharedObject() {
        return "libmain.so";
    }

    @Override
    protected String getMainFunction() {
        return "SDL_main";
    }
}
